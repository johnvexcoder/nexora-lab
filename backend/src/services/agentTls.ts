/**
 * The agent mTLS listener (AGENT_TLS_PORT, default 4443).
 *
 * Only agents holding a client certificate from the agent CA complete the
 * TLS handshake, so nothing else (browsers, scanners) reaches HTTP parsing.
 * It serves the agent-facing endpoints and the stream channel, nothing else,
 * and must be published directly: a TLS-terminating reverse proxy in front
 * of it would strip the client certificate.
 */
import https from 'node:https';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createAgentIngestRouter } from '../routes/agent';
import { getServerCredentials } from '../security/agentPki';
import { agentStreams, STREAM_PATH } from './agentStream';

export function createAgentTlsServer(): https.Server {
  const creds = getServerCredentials();
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb', inflate: false }));
  app.use('/api/agent', createAgentIngestRouter());
  app.use((_req: Request, res: Response) => res.status(404).json({ error: 'not_found' }));
  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (!err.status || err.status >= 500) console.error('[agent/mtls] Unhandled error:', err);
    if (!res.headersSent) res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status === 413 ? 'payload_too_large' : 'internal_error' });
  });

  const server = https.createServer(
    {
      key: creds.keyPem,
      cert: creds.certPem,
      ca: [creds.caPem],
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.3',
    },
    app,
  );
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
  server.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === STREAM_PATH) agentStreams.handleUpgrade(req, socket, head);
    else socket.destroy();
  });
  // Failed handshakes (no or foreign certificate) are expected noise.
  server.on('tlsClientError', () => {});
  return server;
}
