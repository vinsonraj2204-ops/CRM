import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";

function mapProperty(row) {
  const images = row.images || [];
  return {
    id: row.id,
    property_id: row.id,
    property_code: row.property_code,
    is_demo: row.is_demo,
    demo_source: row.demo_source,
    property_ref: `crm:${row.id}`,
    source: "crm",
    demo_data: Boolean(row.is_demo),
    name: row.name,
    property_type: row.property_type,
    transaction_type: row.transaction_type,
    location: row.location,
    city: row.city,
    full_address: row.full_address,
    price: Number(row.price),
    bhk: row.bhk,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms === null ? null : Number(row.bathrooms),
    square_feet: row.square_feet,
    description: row.description,
    amenities: row.amenities || [],
    images,
    image_url: images[0] || "",
    furnishing: row.furnishing,
    availability: row.availability,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const propertyColumns = `
  id, property_code, is_demo, demo_source, name, property_type, transaction_type, location, city, full_address, price,
  bhk, bedrooms, bathrooms, square_feet, description, amenities, images,
  furnishing, availability, created_at, updated_at
`;

export async function listProperties(filters = {}, { activeOnly = false, excludeDemo = false, client = pool } = {}) {
  const conditions = ["archived_at IS NULL"];
  const values = [];
  const add = (condition, value) => {
    values.push(value);
    conditions.push(condition.replace("?", `$${values.length}`));
  };

  if (activeOnly) conditions.push("availability = 'Available'");
  if (excludeDemo) conditions.push("is_demo = FALSE");
  if (filters.q) {
    values.push(`%${filters.q}%`);
    const position = values.length;
    conditions.push(`(property_code ILIKE $${position} OR name ILIKE $${position} OR property_type ILIKE $${position} OR location ILIKE $${position} OR city ILIKE $${position} OR full_address ILIKE $${position})`);
  }
  if (filters.property_id) add("id = ?", filters.property_id);
  if (filters.property_code) add("LOWER(property_code) = LOWER(?)", filters.property_code);
  if (filters.location) {
    add("(location ILIKE ? OR city ILIKE ? OR full_address ILIKE ?)", `%${filters.location}%`);
    const position = values.length;
    conditions[conditions.length - 1] = `(location ILIKE $${position} OR city ILIKE $${position} OR full_address ILIKE $${position})`;
  }
  if (filters.city) add("city ILIKE ?", `%${filters.city}%`);
  if (filters.transaction_type) add("transaction_type = ?", filters.transaction_type);
  if (filters.property_type) add("property_type ILIKE ?", `%${filters.property_type}%`);
  if (filters.bhk !== undefined && filters.bhk !== null) add("bhk = ?", Number(filters.bhk));
  if (filters.bathrooms !== undefined && filters.bathrooms !== null) add("bathrooms = ?", Number(filters.bathrooms));
  if (filters.furnishing) add("furnishing ILIKE ?", `%${filters.furnishing}%`);
  if (filters.amenities) {
    const amenities = String(filters.amenities).split(",").map((amenity) => amenity.trim()).filter(Boolean);
    if (amenities.length) add("amenities @> ?::jsonb", JSON.stringify(amenities));
  }
  if (filters.min_budget !== undefined) add("price >= ?", Number(filters.min_budget));
  if (filters.max_budget !== undefined) add("price <= ?", Number(filters.max_budget));
  if (filters.min_area !== undefined) add("square_feet >= ?", Number(filters.min_area));
  if (filters.max_area !== undefined) add("square_feet <= ?", Number(filters.max_area));
  if (filters.availability) add("availability = ?", filters.availability);

  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(filters.limit) || 50));
  const where = conditions.join(" AND ");
  const countResult = await client.query(`SELECT COUNT(*)::int AS total FROM properties WHERE ${where}`, values);
  const total = countResult.rows[0].total;
  const dataValues = [...values, limit, (page - 1) * limit];
  const result = await client.query(
    `SELECT ${propertyColumns} FROM properties WHERE ${where}
     ORDER BY created_at DESC, id LIMIT $${dataValues.length - 1} OFFSET $${dataValues.length}`,
    dataValues,
  );
  const properties = result.rows.map(mapProperty);
  return {
    properties,
    count: properties.length,
    total,
    page,
    limit,
    pages: Math.ceil(total / limit),
    has_more: page * limit < total,
    alternatives: [],
    alternatives_location_filter_relaxed: false,
  };
}

export async function getProperty(id, { client = pool, activeOnly = false } = {}) {
  const result = await client.query(
    `SELECT ${propertyColumns} FROM properties
     WHERE id = $1 AND archived_at IS NULL ${activeOnly ? "AND availability = 'Available'" : ""}`,
    [id],
  );
  if (!result.rowCount) throw new HttpError(404, "Property not found.", "PROPERTY_NOT_FOUND");
  return mapProperty(result.rows[0]);
}

export async function createProperty(data, userId) {
  const result = await pool.query(
    `INSERT INTO properties (
       id, name, property_type, transaction_type, location, city, full_address, price,
       bhk, bedrooms, bathrooms, square_feet, description, amenities, images,
       furnishing, availability, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18
     ) RETURNING ${propertyColumns}`,
    [
      randomUUID(), data.name, data.property_type, data.transaction_type, data.location,
      data.city, data.full_address, data.price, data.bhk ?? null, data.bedrooms ?? null,
      data.bathrooms ?? null, data.square_feet ?? null, data.description,
      JSON.stringify(data.amenities), JSON.stringify(data.images), data.furnishing,
      data.availability, userId,
    ],
  );
  return mapProperty(result.rows[0]);
}

export async function updateProperty(id, data, { database = pool } = {}) {
  const columns = {
    name: "name",
    property_type: "property_type",
    transaction_type: "transaction_type",
    location: "location",
    city: "city",
    full_address: "full_address",
    price: "price",
    bhk: "bhk",
    bedrooms: "bedrooms",
    bathrooms: "bathrooms",
    square_feet: "square_feet",
    description: "description",
    furnishing: "furnishing",
    availability: "availability",
  };
  const assignments = [];
  const values = [];
  for (const [field, column] of Object.entries(columns)) {
    if (Object.hasOwn(data, field)) {
      values.push(data[field]);
      assignments.push(`${column} = $${values.length}`);
    }
  }
  for (const [field, column] of [["amenities", "amenities"], ["images", "images"]]) {
    if (Object.hasOwn(data, field)) {
      values.push(JSON.stringify(data[field]));
      assignments.push(`${column} = $${values.length}::jsonb`);
    }
  }
  if (!assignments.length) throw new HttpError(400, "Provide at least one property field.", "EMPTY_UPDATE");
  values.push(id);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT id FROM properties WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
      [id],
    );
    if (!current.rowCount) throw new HttpError(404, "Property not found.", "PROPERTY_NOT_FOUND");
    if (Object.hasOwn(data, "availability")) {
      const activeReservation = await client.query(
        `SELECT EXISTS (
           SELECT 1 FROM property_reservations
           WHERE property_id = $1 AND status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed')
         ) AS active`,
        [id],
      );
      if (activeReservation.rows[0].active && data.availability !== "Reserved") {
        throw new HttpError(409, "Cancel or expire the active reservation before changing property availability.", "PROPERTY_HAS_ACTIVE_RESERVATION");
      }
    }
    values.push(id);
    const result = await client.query(
      `UPDATE properties SET ${assignments.join(", ")}, updated_at = NOW()
       WHERE id = $${values.length} AND archived_at IS NULL RETURNING ${propertyColumns}`,
      values,
    );
    await client.query("COMMIT");
    return mapProperty(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function archiveProperty(id, { database = pool } = {}) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query(
      "SELECT id FROM properties WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
      [id],
    );
    if (!current.rowCount) throw new HttpError(404, "Property not found.", "PROPERTY_NOT_FOUND");
    const activeReservation = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM property_reservations
         WHERE property_id = $1 AND status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed')
       ) AS active`,
      [id],
    );
    if (activeReservation.rows[0].active) {
      throw new HttpError(409, "Cancel or expire the active reservation before archiving this property.", "PROPERTY_HAS_ACTIVE_RESERVATION");
    }
    await client.query(
      "UPDATE properties SET archived_at = NOW(), updated_at = NOW() WHERE id = $1 AND archived_at IS NULL",
      [id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
