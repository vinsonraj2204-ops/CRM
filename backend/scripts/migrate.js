import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pool } from "../src/db/pool.js";

const migrationsPath = fileURLToPath(new URL("../migrations/", import.meta.url));
const client = await pool.connect();

try {
  await client.query("BEGIN");
  await client.query("SET LOCAL search_path TO public");
  await client.query("SELECT pg_advisory_xact_lock(7241042026)");
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const migrationFiles = (await readdir(migrationsPath))
    .filter((name) => /^\d+_.+\.sql$/.test(name))
    .sort();
  for (const filename of migrationFiles) {
    const version = filename.replace(/\.sql$/, "");
    const current = await client.query("SELECT 1 FROM public.schema_migrations WHERE version = $1", [version]);
    if (current.rowCount) continue;
    await client.query(await readFile(new URL(`../migrations/${filename}`, import.meta.url), "utf8"));
    await client.query("INSERT INTO public.schema_migrations (version) VALUES ($1)", [version]);
  }
  await client.query("COMMIT");
  console.log("Database migration check completed.");
} catch (error) {
  await client.query("ROLLBACK");
  console.error("Database migration failed:", error.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
