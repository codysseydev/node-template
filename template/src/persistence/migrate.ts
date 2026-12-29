import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Kysely } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';

const MIGRATIONS = join(import.meta.dirname, 'migrations');

/** Applies every migration that this database has not had yet and returns their names. Throws when one fails. */
export async function migrateToLatest<Tables>(
  database: Kysely<Tables>,
  folder = MIGRATIONS,
): Promise<string[]> {
  const migrator = new Migrator({
    db: database,
    // A branch that merges late may bring a migration older than the last one applied.
    allowUnorderedMigrations: true,
    provider: new FileMigrationProvider({
      fs: { readdir },
      path: { join },
      migrationFolder: folder,
      onFileIgnored: (fileName, reason) => {
        throw new Error(
          `${fileName} is in the migrations folder and is not a migration: ${reason}`,
        );
      },
    }),
  });
  // Kysely returns the error of a failed migration, it does not throw it.
  const { error, results = [] } = await migrator.migrateToLatest();
  if (error !== undefined) {
    const failed = results.find((result) => result.status === 'Error')?.migrationName;
    throw new Error(`The migration ${failed ?? 'run'} failed`, { cause: error });
  }
  return results.map((result) => result.migrationName);
}
