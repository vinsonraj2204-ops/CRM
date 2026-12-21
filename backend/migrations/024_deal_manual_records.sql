ALTER TABLE deals
    ALTER COLUMN lead_id DROP NOT NULL,
    ALTER COLUMN property_id DROP NOT NULL,
    ADD COLUMN customer_name TEXT,
    ADD COLUMN customer_phone TEXT,
    ADD COLUMN customer_email TEXT,
    ADD COLUMN property_name TEXT,
    ADD COLUMN property_location TEXT,
    ADD COLUMN property_city TEXT,
    ADD COLUMN property_price NUMERIC(14, 2),
    ADD COLUMN archived_at TIMESTAMPTZ,
    ADD CONSTRAINT deals_customer_source_check
        CHECK (lead_id IS NOT NULL OR NULLIF(BTRIM(customer_name), '') IS NOT NULL),
    ADD CONSTRAINT deals_property_source_check
        CHECK (property_id IS NOT NULL OR NULLIF(BTRIM(property_name), '') IS NOT NULL);

CREATE INDEX deals_active_created_idx ON deals (created_at DESC, id) WHERE archived_at IS NULL;
