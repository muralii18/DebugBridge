import { closeDbPool } from '../config/database';
import { getMigrationStatus, runMigrations } from '../database/migrator';

const main = async (): Promise<void> => {
  const command = process.argv[2] ?? 'up';

  try {
    if (command === 'status') {
      const status = await getMigrationStatus();
      console.log(
        `PostgreSQL ${status.serverVersion} (version_num=${status.serverVersionNum})`
      );
      console.log(`Applied migrations: ${status.applied.length}`);
      for (const row of status.applied) {
        console.log(`  [applied] ${row.version}_${row.name} (${row.execution_ms}ms)`);
      }
      console.log(`Pending migrations: ${status.pending.length}`);
      for (const item of status.pending) {
        console.log(`  [pending] ${item.fileName}`);
      }
      return;
    }

    if (command === 'up') {
      const result = await runMigrations();
      console.log(
        `PostgreSQL ${result.serverVersion} (version_num=${result.serverVersionNum}) via ${result.connectionSource ?? 'DATABASE_URL'}`
      );
      if (result.appliedNow.length === 0) {
        console.log(
          `Database is up to date. Skipped ${result.skippedCount} already-applied migration(s).`
        );
      } else {
        for (const item of result.appliedNow) {
          console.log(
            `Applied migration ${item.version}_${item.name} in ${item.executionMs}ms.`
          );
        }
        if (result.skippedCount > 0) {
          console.log(`Skipped ${result.skippedCount} already-applied migration(s).`);
        }
      }
      return;
    }

    console.error(`Unknown migration command "${command}". Supported: up, status`);
    process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected migration error';
    console.error(`[Migration Error] ${message}`);
    process.exitCode = 1;
  } finally {
    await closeDbPool();
  }
};

void main();
