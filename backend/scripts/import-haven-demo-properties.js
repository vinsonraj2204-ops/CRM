import { randomUUID } from "node:crypto";
import { config } from "../src/config.js";
import { pool } from "../src/db/pool.js";

const expectedDemoCount = 50;
const demoSource = "haven_seed";
const insertMissingProperty = `
  INSERT INTO public.properties (
    id, property_code, is_demo, demo_source, name, property_type, transaction_type,
    location, city, full_address, price, bhk, bedrooms, bathrooms, square_feet,
    description, amenities, images, furnishing, availability
  ) VALUES (
    $1, $2, TRUE, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
    $15, $16::jsonb, $17::jsonb, $18, $19
  )
  ON CONFLICT (property_code) WHERE property_code IS NOT NULL
  DO NOTHING
  RETURNING property_code
`;

async function fetchDemoProperties() {
  if (!config.aiAgentBaseUrl) {
    throw new Error("AI_AGENT_BASE_URL must point to the Haven API before importing demos.");
  }

  const propertiesByCode = new Map();
  let pageCount = 1;
  for (let page = 1; page <= pageCount; page += 1) {
    const url = new URL("/api/inventory", `${config.aiAgentBaseUrl}/`);
    url.searchParams.set("limit", "50");
    url.searchParams.set("page", String(page));
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`Haven inventory returned HTTP ${response.status}.`);
    }

    const inventory = await response.json();
    if (
      !inventory
      || !Array.isArray(inventory.properties)
      || inventory.demo_total !== expectedDemoCount
      || !Number.isInteger(inventory.pages)
      || inventory.pages < 1
      || inventory.pages > 100
    ) {
      throw new Error("Haven returned an invalid or incomplete demo inventory.");
    }
    pageCount = inventory.pages;

    for (const property of inventory.properties) {
      if (property.demo_data !== true || property.source !== "haven_demo") continue;
      const code = property.id;
      const images = Array.isArray(property.images)
        ? property.images
        : property.image_url
          ? [property.image_url]
          : [];
      if (
        typeof code !== "string"
        || !code
        || property.property_ref !== `demo:${code}`
        || propertiesByCode.has(code)
        || typeof property.name !== "string"
        || typeof property.property_type !== "string"
        || !["sale", "rent"].includes(property.transaction_type)
        || typeof property.location !== "string"
        || typeof property.city !== "string"
        || typeof property.full_address !== "string"
        || !Number.isFinite(Number(property.price))
        || !Array.isArray(property.amenities)
        || !images.length
        || images.some((image) => typeof image !== "string" || !/^https?:\/\//i.test(image))
        || typeof property.availability !== "string"
      ) {
        throw new Error(`Haven returned incomplete or duplicate demo property data for code ${String(code)}.`);
      }
      propertiesByCode.set(code, { ...property, images });
    }
  }

  if (propertiesByCode.size !== expectedDemoCount) {
    throw new Error(`Expected ${expectedDemoCount} unique Haven demo properties; received ${propertiesByCode.size}.`);
  }
  return [...propertiesByCode.values()];
}

async function importDemoProperties() {
  const demoProperties = await fetchDemoProperties();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const insertedCodes = [];
    const skippedCodes = [];
    for (const property of demoProperties) {
      const result = await client.query(insertMissingProperty, [
        randomUUID(),
        property.id,
        demoSource,
        property.name,
        property.property_type,
        property.transaction_type,
        property.location,
        property.city,
        property.full_address,
        Number(property.price),
        property.bhk ?? null,
        property.bedrooms ?? null,
        property.bathrooms ?? null,
        property.square_feet ?? null,
        property.description || "",
        JSON.stringify(property.amenities),
        JSON.stringify(property.images),
        property.furnishing || "Unfurnished",
        property.availability,
      ]);
      (result.rowCount === 1 ? insertedCodes : skippedCodes).push(property.id);
    }
    await client.query("COMMIT");
    console.log(`Inserted ${insertedCodes.length} missing Haven demo properties; skipped ${skippedCodes.length} existing property codes.`);
    if (skippedCodes.length) console.log(`Skipped existing property codes: ${skippedCodes.join(", ")}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

importDemoProperties().catch((error) => {
  console.error("Haven demo import failed:", error.message);
  process.exitCode = 1;
});
