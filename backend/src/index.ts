import { startWriting } from './ai/start';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from './app';
import { Simulator } from './services/simulator';
import { seedDemoHistory } from './services/demoHistory';
import { emitDemoLogs, seedDemoLogs } from './services/demoLogs';
import { MockMetricsProvider } from './providers/mockMetricsProvider';
import { ProxmoxMetricsProvider } from './providers/proxmoxMetricsProvider';
import { DockerMetricsProvider } from './providers/dockerMetricsProvider';
import { CompositeProvider } from './providers/compositeProvider';
import { AgentMetricsProvider } from './providers/agentMetricsProvider';
import { MockNotificationsProvider } from './providers/mockNotificationsProvider';
import type { MetricsProvider, TelemetryBroadcaster } from './providers/types';
import type { Notification } from './types';
import { attachWebSocket } from './ws';
import { config, validateProductionConfig } from './config';
import { getDb, insertMetrics } from './db/database';
import { purgeSimulatedMetrics } from './metrics/sqliteStore';
import { startMetricsHistory } from './metrics/history';
import { startLogStore } from './logs/service';
import { purgeSimulatedLogs } from './logs/store';
import { pruneEvents } from './routes/agent';
import { purgeAudit } from './security/audit';
import { bootstrapSecurity } from './security/boot';
import { startBackupScheduler } from './services/backupScheduler';
import { startHeartbeat } from './services/heartbeat';
import { takeLock } from './services/instanceLock';
import { onStopSignals } from './services/shutdown';
import { finishBringBack } from './copies/bringBack';
import { startCopies } from './copies/engine';
import { notifyDispatcher } from './services/notifyDispatch';
import { startAlerts } from './alerts/engine';
import { onAlertsChanged } from './alerts/changes';
import { prepareRules } from './alerts/store';
import { seedDemoIncidents } from './services/demoAlerts';
import { seedDemoSites } from './services/demoSites';
import { seedDemoOperations } from './services/demoOperations';
import { registerNotificationBus } from './services/notificationBus';
import { startSslChecker } from './services/sslChecker';
import { startNetworkBandwidth } from './services/networkBandwidth';
import { createAgentTlsServer } from './services/agentTls';
import { pruneEnrollmentTokens } from './services/agentEnrollment';
import { onOperateChanged } from './operate/changes';
import { useEngine as useDemoEngine } from './operate/demo';
import { startOperate } from './operate';
import { onBoardsChanged } from './boards/changes';
import { startStatusPage } from './boards/status';
import { prepareBoards } from './services/demoBoards';

async function bootstrap(): Promise<void> {
  // The database, its backups and keys are for this user only
  process.umask(0o077);
  validateProductionConfig();
  onStopSignals();
  await takeLock(() => {
    // Writing even one more line could damage what the other one does
    console.error('[nexora] another Nexora has taken over this data folder. This one stops.');
    process.exit(1);
  });
  finishBringBack();
  getDb();
  bootstrapSecurity();

  let metrics: MetricsProvider;
  let broadcaster: TelemetryBroadcaster;

  // Notifications provider — created early so Docker state-change callbacks
  // can ingest + dispatch directly without going through the broadcaster pipeline.
  const notifications = new MockNotificationsProvider();

  /** Push a notification to the database and WebSocket clients. */
  const dispatchNotification = (n: Notification): void => {
    notifications.ingest(n);
    wsBroadcastNotifications([n]);
  };

  // Will be wired once attachWebSocket() returns; safe to call before that
  // because the array starts empty — calls are buffered.
  const pendingWsNotifications: Notification[][] = [];
  let wsBroadcastNotifications = (items: Notification[]) => { pendingWsNotifications.push(items); };

  if (config.mockMode) {
    // Fill in demo history so charts are populated from first boot.
    const seeded = seedDemoHistory();
    if (seeded > 0) console.log(`[nexora] seeded ${seeded} demo history points`);

    const lines = seedDemoLogs();
    if (lines > 0) console.log(`[nexora] seeded ${lines} demo log lines`);

    const simulator = new Simulator();
    simulator.onTick((snapshots) => emitDemoLogs(snapshots));
    simulator.start();
    useDemoEngine(simulator.engine);
    metrics = new MockMetricsProvider(simulator.engine);
    broadcaster = simulator;
  } else {
    const purged = purgeSimulatedMetrics();
    if (purged > 0) console.log(`[nexora] removed ${purged} simulated history points left over from demo mode`);
    const purgedLines = purgeSimulatedLogs();
    if (purgedLines > 0) console.log(`[nexora] removed ${purgedLines} simulated log lines left over from demo mode`);

    const liveProviders: (MetricsProvider & TelemetryBroadcaster)[] = [];

    // 1. Proxmox Provider (Optional)
    if (config.proxmox.enabled) {
      try {
        const proxmox = new ProxmoxMetricsProvider();
        await proxmox.start();
        liveProviders.push(proxmox as any);
        console.log(`[nexora] proxmox provider active (${config.proxmox.host})`);
      } catch (err) {
        console.error('[nexora] Proxmox provider failed to start:', err instanceof Error ? err.message : err);
      }
    }

    // 2. Docker Provider (Optional)
    if (config.docker.enabled) {
      try {
        const docker = new DockerMetricsProvider();
        docker.onContainerStateChange = (name, image, event) => {
          // A stop event alone is not crash evidence → report OFFLINE, never CRASHED.
          // Whether it matters is up to the alert rules; this only records it.
          const severity: 'warning' | 'success' = event === 'stopped' ? 'warning' : 'success';
          const title = event === 'stopped'
            ? 'SERVICE ALERT'
            : 'SERVICE RECOVERED';
          const message = event === 'stopped'
            ? `Status: OFFLINE\nResource: Container\nName: ${name}\nImage: ${image}\n\nDetected At:\n${new Date().toLocaleString('sv-SE')}\n\nPrevious Status:\nRUNNING\n\nCurrent Status:\nOFFLINE`
            : `Status: RESTARTED\nResource: Container\nName: ${name}\nImage: ${image}\n\nRestart Detected At:\n${new Date().toLocaleString('sv-SE')}\n\nPrevious Status:\nOFFLINE\n\nCurrent Status:\nONLINE`;

          const n: Notification = {
            id: `ntf-docker-${event}-${name}-${crypto.randomUUID()}`,
            title,
            message,
            severity,
            timestamp: Date.now(),
            read: false,
            serverId: `docker-${name}`,
          };

          dispatchNotification(n);
        };
        await docker.start();
        liveProviders.push(docker as any);
        console.log(`[nexora] docker provider active (host: ${config.docker.host})`);
      } catch (err) {
        console.error('[nexora] Docker provider failed to start:', err instanceof Error ? err.message : err);
      }
    }

    // 3. Fallback/Composite logic
    const hasProxmox = liveProviders.some((p) => p instanceof ProxmoxMetricsProvider);
    if (liveProviders.length === 0 || !hasProxmox) {
      if (liveProviders.length > 0) {
        console.warn('[nexora] No Proxmox provider available. Falling back to AgentMetricsProvider for primary metrics.');
      } else {
        console.warn('[nexora] No Proxmox or Docker configured. Running with AgentMetricsProvider.');
      }
      const agentProvider = new AgentMetricsProvider();
      await agentProvider.start();
      metrics = agentProvider;
      broadcaster = agentProvider;
    } else {
      // Always use CompositeProvider to ensure agent reconciliation runs
      metrics = new (CompositeProvider as any)(liveProviders[0], liveProviders[1]) as any;
      broadcaster = metrics as any;
    }
  }

  // Ingest live notifications from the broadcaster (Proxmox storage, demo
  // notices). Docker notifications go through dispatchNotification() directly.
  broadcaster.onNotifications((items) => {
    for (const n of items) {
      notifications.ingest(n);
      if (n.severity === 'warning' || n.severity === 'critical') notifyDispatcher.notifyStorage(n.title, n.message, n.severity);
    }
  });

  // Record every tick exactly once, whichever provider produced it.
  broadcaster.onTick((snapshots) => insertMetrics(snapshots));

  const app = createApp({ metrics, notifications });
  const server = http.createServer(app);

  const { broadcastNotifications, broadcastAlertsChanged, broadcastOperateChanged, broadcastBoardsChanged } = attachWebSocket(server, broadcaster, metrics);
  wsBroadcastNotifications = broadcastNotifications;

  // Flush any Docker notifications that arrived before the WS handle was ready.
  for (const batch of pendingWsNotifications) {
    broadcastNotifications(batch);
  }

  // Wire the shared notification bus so agent routes can dispatch notifications
  registerNotificationBus((n) => notifications.ingest(n), broadcastNotifications);

  prepareRules();
  if (config.mockMode) {
    const incidents = seedDemoIncidents(metrics);
    if (incidents > 0) console.log(`[nexora] seeded ${incidents} demo incidents`);
  }
  onAlertsChanged(broadcastAlertsChanged);
  onOperateChanged(broadcastOperateChanged);
  onBoardsChanged(broadcastBoardsChanged);

  startMetricsHistory();
  startLogStore();
  startAlerts(metrics);
  startOperate(metrics);
  if (config.mockMode) {
    seedDemoOperations(metrics);
    seedDemoSites();
  }
  startWriting(metrics);
  await prepareBoards(metrics);
  startStatusPage(metrics);
  startBackupScheduler();
  startCopies();
  startHeartbeat();
  startSslChecker();
  startNetworkBandwidth();

  if (config.agentTls.enabled) {
    try {
      const agentTls = createAgentTlsServer();
      agentTls.on('error', (err) => console.error('[nexora] agent mTLS listener error:', err.message));
      agentTls.listen(config.agentTls.port, config.host, () => {
        console.log(`[nexora] agent mTLS listener on ${config.host}:${config.agentTls.port}`);
      });
    } catch (err) {
      console.error('[nexora] agent mTLS listener disabled:', err instanceof Error ? err.message : err);
    }
  }
  pruneEnrollmentTokens();
  setInterval(pruneEnrollmentTokens, 6 * 3_600_000).unref();
  const tidy = () => {
    purgeAudit();
    pruneEvents();
  };
  tidy();
  setInterval(tidy, 6 * 3_600_000).unref();

  server.listen(config.port, config.host, () => {
    console.log(`[nexora] backend listening on http://${config.host}:${config.port}`);
    console.log(`[nexora] mock mode: ${config.mockMode}`);
    console.log(`[nexora] telemetry interval: ${config.telemetryIntervalMs}ms`);
    console.log(`[nexora] ws endpoint: ws://${config.host}:${config.port}/ws`);
  });
}

bootstrap().catch((err) => {
  console.error('[nexora] fatal startup error', err);
  process.exit(1);
});
