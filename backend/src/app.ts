import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { createRouter, type ApiContext } from './routes';
import { createAuthRouter } from './auth/routes';
import { createAdminRouter } from './admin/routes';
import { authenticateAgent, createAgentRouter } from './routes/agent';
import { createAlertsRouter } from './routes/alerts';
import { createCopiesRouter } from './routes/copies';
import { createBoardsRouter, createStatusRouter, createWallRouter, createWallsRouter } from './routes/boards';
import { wallMayRead } from './boards/walls';
import { createLogsRouter } from './routes/logs';
import { createMetricsRouter, createPrometheusHandler } from './routes/metrics';
import { createOperateRouter } from './routes/operate';
import { securityHeaders } from './security/headers';
import { allowScreens, mutationGuard } from './security/middleware';
import { config } from './config';
import crypto from 'node:crypto';
import { clientKey, hit } from './security/rateLimit';
import { loadSessionQuietly } from './security/session';
import { tokenAuth } from './security/tokens';
import { createPushRouter } from './routes/push';
import { createSitesRouter } from './routes/sites';
import { createMcpHandler } from './ai/mcp';
import { createAiRouter } from './routes/ai';
import { createTokensRouter, openApiHandler } from './routes/tokens';

/** What somebody Nexora doesn't know may send at once, in bytes. */
const SMALL_BODY = 65_536;

/** Minimal cookie parser (avoids a runtime dependency for two cookies). */
function cookieParser(req: Request, _res: Response, next: NextFunction): void {
  const cookies: Record<string, string> = {};
  const header = req.headers.cookie;
  if (header) {
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      try {
        cookies[key] = decodeURIComponent(value);
      } catch {
        cookies[key] = value;
      }
    }
  }
  req.cookies = cookies;
  next();
}

export function createApp(ctx: ApiContext): Express {
  const app = express();

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(cookieParser);
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = /^[\w-]{1,64}$/.exec(req.header('x-request-id') ?? '')?.[0] ?? crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);
    const startedAt = Date.now();
    res.on('finish', () => {
      // The agent on this host ships this very output: a line per log batch
      // would make the next batch
      const path = req.originalUrl.split('?')[0].slice(0, 300);
      if (path === '/api/agent/logs' && res.statusCode < 400) return;
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        service: 'nexora-backend',
        requestId,
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      }));
    });
    next();
  });
  app.use(cors({ origin: config.origins, credentials: true }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    // Whoever checks that Nexora is up has a count of its own, or a busy page could make it look down
    const check = req.method === 'GET' && (req.path === '/api/health' || req.path === '/api/ping');
    const limit = hit(`${check ? 'check' : 'api'}:${clientKey(req)}`, 1_200);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'too_many_requests' });
      return;
    }
    next();
  });

  allowScreens((req) => wallMayRead(req, ctx.metrics));

  // Programs with an API token; from here on `req.auth` says so
  app.use('/api', tokenAuth);

  // Reading a body keeps everybody else waiting, so strangers get to send little of it,
  // and nobody something packed that unfolds into a lot
  const small = express.json({ limit: SMALL_BODY, inflate: false });
  const large = express.json({ limit: '2mb', inflate: false });
  app.use((req, res, next) => {
    const fits = req.headers['transfer-encoding'] === undefined && Number(req.headers['content-length'] ?? 0) <= SMALL_BODY;
    (!fits && (req.auth || loadSessionQuietly(req) || authenticateAgent(req).ok) ? large : small)(req, res, next);
  });

  // Before the guard: it takes tokens only and changes nothing, although it is a POST
  const mcp = createMcpHandler(ctx.metrics);
  app.post('/api/mcp', (req, res, next) => void mcp(req, res).catch(next));
  app.all('/api/mcp', (_req, res) => void res.setHeader('Allow', 'POST').status(405).json({ error: 'method_not_allowed' }));

  // Global mutation guard: CSRF + read-only/emergency/safe modes.
  app.use('/api', mutationGuard);

  app.get('/metrics', createPrometheusHandler(ctx.metrics));
  app.get('/api/openapi.json', openApiHandler);
  app.get('/api/ping', (_req, res) => res.json({ pong: true, ts: Date.now() }));

  app.use('/api/auth', createAuthRouter());
  app.use('/api/admin', createAdminRouter());
  app.use('/api/agent', createAgentRouter());
  app.use('/api/metrics', createMetricsRouter(ctx.metrics));
  app.use('/api/logs', createLogsRouter(ctx.metrics));
  app.use('/api/alerts', createAlertsRouter(ctx.metrics));
  app.use('/api/operate', createOperateRouter(ctx.metrics));
  app.use('/api/boards', createBoardsRouter(ctx.metrics));
  app.use('/api/walls', createWallsRouter());
  app.use('/api/wall', createWallRouter(ctx.metrics));
  app.use('/api/status', createStatusRouter(ctx.metrics));
  app.use('/api/tokens', createTokensRouter());
  app.use('/api/sites', createSitesRouter(ctx.metrics));
  app.use('/api/push', createPushRouter());
  app.use('/api/copies', createCopiesRouter());
  app.use('/api/ai', createAiRouter(ctx.metrics));
  app.use('/api', createRouter(ctx));

  // SPA-ish friendly 404 for unknown API routes.
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // Global error handler — prevents socket hang up from uncaught errors
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    // A body that is broken or too big. The error carries that body, so it must not get into the log
    if (err.status !== undefined && err.status >= 400 && err.status < 500) {
      if (!res.headersSent) res.status(err.status).json({ error: err.status === 413 ? 'too_large' : 'invalid_request', message: err.status === 413 ? 'That is too much at once.' : 'The request is not valid JSON.' });
      return;
    }
    console.error('[express] Unhandled error:', err.stack ?? err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'internal_error', requestId: res.getHeader('X-Request-Id') });
    }
  });

  return app;
}
