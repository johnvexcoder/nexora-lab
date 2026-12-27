/**
 * Standalone seeding script: `npm run seed -w backend`
 * Drops the simulated history and regenerates it. Real history is left alone.
 */
import { countMetrics } from '../db/database';
import { purgeSimulatedMetrics } from '../metrics/sqliteStore';
import { seedDemoHistory } from '../services/demoHistory';
import { config } from '../config';

purgeSimulatedMetrics();
const seeded = seedDemoHistory();
console.log(`Seeded ${seeded} history points (${config.historyRetentionHours}h of samples, ${config.historyRollupDays} days of 5-minute rollups).`);
console.log(`Raw samples in db: ${countMetrics()}`);
