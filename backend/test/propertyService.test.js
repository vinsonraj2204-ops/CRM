import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { listProperties, updateProperty } = await import("../src/services/propertyService.js");
const { propertyQuerySchema } = await import("../src/validation/schemas.js");

const demoProperty = {
  id: "00000000-0000-4000-8000-000000000001",
  property_code: "CHN-001",
  is_demo: true,
  demo_source: "haven_seed",
  name: "Demo home",
  property_type: "Apartment",
  transaction_type: "sale",
  location: "Porur",
  city: "Chennai",
  full_address: "Porur, Chennai",
  price: "5800000.00",
  bhk: 2,
  bedrooms: 2,
  bathrooms: "2.0",
  square_feet: 1080,
  description: "",
  amenities: [],
  images: ["https://images.example/demo.jpg"],
  furnishing: "Unfurnished",
  availability: "Available",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

function fakeClient(rows) {
  const statements = [];
  const parameters = [];
  return {
    statements,
    parameters,
    async query(statement, values = []) {
      statements.push(statement);
      parameters.push(values);
      return statement.includes("COUNT(*)")
        ? { rows: [{ total: rows.length }] }
        : { rows };
    },
  };
}

test("property responses include the code and demo marker", async () => {
  const client = fakeClient([demoProperty]);
  const result = await listProperties({}, { client });

  assert.equal(result.properties[0].property_code, "CHN-001");
  assert.equal(result.properties[0].is_demo, true);
  assert.equal(result.properties[0].demo_source, "haven_seed");
  assert.equal(result.properties[0].demo_data, true);
});

test("integration inventory excludes demo rows and property search includes codes", async () => {
  const client = fakeClient([]);
  await listProperties({ q: "CHN-001" }, { activeOnly: true, excludeDemo: true, client });

  assert.match(client.statements[0], /is_demo = FALSE/);
  assert.match(client.statements[0], /property_code ILIKE/);
});

test("integration property lookup supports exact CRM IDs and case-insensitive property codes", async () => {
  const parsed = propertyQuerySchema.safeParse({
    property_id: "property-uuid",
    property_code: "SCX-101",
  });
  assert.equal(parsed.success, true);

  const client = fakeClient([]);
  await listProperties(
    { property_id: "property-uuid", property_code: "SCX-101" },
    { activeOnly: true, excludeDemo: true, client },
  );

  assert.match(client.statements[0], /id = \$1/);
  assert.match(client.statements[0], /LOWER\(property_code\) = LOWER\(\$2\)/);
  assert.deepEqual(client.parameters[0], [
    "property-uuid",
    "SCX-101",
  ]);
});

test("property updates pass exactly the values referenced by SQL placeholders", async () => {
  const calls = [];
  const client = {
    async query(statement, values = []) {
      calls.push({ statement, values });
      if (statement.startsWith("SELECT id FROM properties")) {
        return { rowCount: 1, rows: [{ id: demoProperty.id }] };
      }
      if (statement.startsWith("UPDATE properties")) {
        return { rowCount: 1, rows: [{ ...demoProperty, name: "Updated home", price: "6000000.00" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { async connect() { return client; } };

  await updateProperty(demoProperty.id, { name: "Updated home", price: 6000000 }, { database });

  const update = calls.find(({ statement }) => statement.startsWith("UPDATE properties"));
  const placeholderIndexes = [...update.statement.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  assert.equal(Math.max(...placeholderIndexes), update.values.length);
  assert.deepEqual(update.values, ["Updated home", 6000000, demoProperty.id]);
});

test("manual property availability cannot overwrite an active reservation", async () => {
  const statements = [];
  let released = false;
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("SELECT id FROM properties")) return { rowCount: 1, rows: [{ id: demoProperty.id }] };
      if (statement.includes("SELECT EXISTS")) return { rowCount: 1, rows: [{ active: true }] };
      return { rowCount: 1, rows: [] };
    },
    release() {
      released = true;
    },
  };
  const database = { async connect() { return client; } };

  await assert.rejects(
    updateProperty(demoProperty.id, { availability: "Available" }, { database }),
    (error) => error.code === "PROPERTY_HAS_ACTIVE_RESERVATION" && error.status === 409,
  );
  assert.equal(statements.some((statement) => statement.startsWith("UPDATE properties")), false);
  assert.ok(statements.includes("ROLLBACK"));
  assert.equal(released, true);
});
