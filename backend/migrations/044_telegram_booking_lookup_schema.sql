ALTER TABLE deals
    ALTER COLUMN lead_id DROP NOT NULL,
    ALTER COLUMN property_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS site_visit_id UUID REFERENCES site_visits(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reservation_id UUID REFERENCES property_reservations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS customer_name TEXT,
    ADD COLUMN IF NOT EXISTS customer_phone TEXT,
    ADD COLUMN IF NOT EXISTS customer_email TEXT,
    ADD COLUMN IF NOT EXISTS property_name TEXT,
    ADD COLUMN IF NOT EXISTS property_location TEXT,
    ADD COLUMN IF NOT EXISTS property_city TEXT,
    ADD COLUMN IF NOT EXISTS property_price NUMERIC(14, 2);

CREATE INDEX IF NOT EXISTS deals_site_visit_idx ON deals (site_visit_id);
CREATE INDEX IF NOT EXISTS deals_reservation_idx ON deals (reservation_id);
