import { existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const dataDir = process.argv[2] ?? ".data/pglite";
if (!existsSync(dataDir)) {
  throw new Error("The generated CMS database directory does not exist");
}
const db = new PGlite(dataDir);
const secrets = [
  "sk_test_generated_fixture",
  "whsec_generated_fixture",
  "local-smoke-secret-not-for-production-1234",
  "local-recovery-secret-not-for-production-1234",
];
const quote = (value) => `"${value.replaceAll('"', '""')}"`;

try {
  const tables = await db.query(
    "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  );
  if (tables.rows.length === 0) {
    throw new Error("The generated CMS database has no tables to inspect");
  }
  for (const { table_schema: schema, table_name: table } of tables.rows) {
    const relation = `${quote(schema)}.${quote(table)}`;
    for (const secret of secrets) {
      const result = await db.query(
        `SELECT EXISTS (SELECT 1 FROM ${relation} AS row WHERE position($1 in row_to_json(row)::text) > 0) AS found`,
        [secret],
      );
      if (result.rows[0].found) {
        throw new Error(`A fixture secret was persisted in ${relation}`);
      }
    }
  }
  process.stdout.write(`Checked ${tables.rows.length} database tables for fixture secrets.\n`);
} finally {
  await db.close();
}
