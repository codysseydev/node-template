import { readConfig } from '../src/config/config.ts';
import { openDatabase } from '../src/persistence/database.ts';
import { migrateToLatest } from '../src/persistence/migrate.ts';
import { JsonLogger } from '../src/shared/logger.ts';

const { database: settings } = readConfig();
const database = openDatabase(
  { ...settings, poolSize: 1, queryTimeoutMs: settings.migrationTimeoutMs },
  new JsonLogger(),
);
try {
  const applied = await migrateToLatest(database);
  console.log(applied.length === 0 ? 'Nothing to migrate.' : `Applied: ${applied.join(', ')}`);
} finally {
  await database.destroy();
}
