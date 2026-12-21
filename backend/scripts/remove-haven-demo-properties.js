import { pool } from "../src/db/pool.js";

const confirmationFlag = "--confirm-haven-demo-removal";

async function removeHavenDemoProperties() {
  if (!process.argv.includes(confirmationFlag)) {
    throw new Error(`Refusing to delete demo records without ${confirmationFlag}.`);
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path TO public");
    const selected = await client.query(
      `SELECT id
       FROM public.properties
       WHERE is_demo IS TRUE AND demo_source = 'haven_seed'
       FOR UPDATE`,
    );
    const ids = selected.rows.map((row) => row.id);
    if (!ids.length) {
      await client.query("COMMIT");
      console.log("No Haven demo properties were found.");
      return;
    }

    const references = await client.query(
      `SELECT
         (SELECT COUNT(*)::int FROM public.leads WHERE property_id = ANY($1::uuid[])) AS leads,
         (SELECT COUNT(*)::int FROM public.site_visits WHERE property_id = ANY($1::uuid[])) AS site_visits`,
      [ids],
    );
    const { leads, site_visits: siteVisits } = references.rows[0];
    if (leads || siteVisits) {
      throw new Error(`Refusing removal: Haven demos are referenced by ${leads} leads and ${siteVisits} site visits.`);
    }

    const deleted = await client.query(
      `DELETE FROM public.properties
       WHERE id = ANY($1::uuid[]) AND is_demo IS TRUE AND demo_source = 'haven_seed'`,
      [ids],
    );
    await client.query("COMMIT");
    console.log(`Removed ${deleted.rowCount} Haven demo properties.`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

removeHavenDemoProperties().catch((error) => {
  console.error("Haven demo cleanup failed:", error.message);
  process.exitCode = 1;
});
