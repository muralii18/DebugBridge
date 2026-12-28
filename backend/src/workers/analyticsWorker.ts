import { configureDbPoolDefaults } from '../config/database';
import { env } from '../config/env';
import {
  DEFAULT_ANALYTICS_BATCH_SIZE,
  DEFAULT_ANALYTICS_LOOKBACK_SECONDS,
  DEFAULT_ANALYTICS_POLL_INTERVAL_MS,
  startAnalyticsWorkerLoop,
} from '../services/streamAnalyticsWorker.service';

configureDbPoolDefaults({ max: env.db.workerPoolMax });

const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const pollIntervalMs = parsePositiveInt(
  process.env.ANALYTICS_POLL_INTERVAL_MS,
  DEFAULT_ANALYTICS_POLL_INTERVAL_MS
);
const batchSize = parsePositiveInt(
  process.env.ANALYTICS_BATCH_SIZE,
  DEFAULT_ANALYTICS_BATCH_SIZE
);
const lookbackSeconds = parsePositiveInt(
  process.env.ANALYTICS_LOOKBACK_SECONDS,
  DEFAULT_ANALYTICS_LOOKBACK_SECONDS
);

console.log(
  `DebugBridge Stream Analytics Worker starting (poll=${pollIntervalMs}ms, batch=${batchSize}, lookback=${lookbackSeconds}s)...`
);

const workerHandle = startAnalyticsWorkerLoop({
  pollIntervalMs,
  batchSize,
  lookbackSeconds,
  closePoolOnStop: true,
});

let shuttingDown = false;
const handleShutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[Analytics Worker] Received ${signal}. Completing active batch cleanly...`);
  await workerHandle.stop();
  console.log('[Analytics Worker] Shutdown complete.');
  process.exit(0);
};

process.on('SIGINT', () => {
  void handleShutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void handleShutdown('SIGTERM');
});
