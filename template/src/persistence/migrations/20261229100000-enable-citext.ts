import { sql, type Kysely } from 'kysely';

// Text that compares without regard to case, for columns such as an email address.
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`create extension if not exists citext`.execute(database);
}
