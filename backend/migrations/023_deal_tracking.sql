ALTER TABLE deals
    ADD COLUMN IF NOT EXISTS site_visit_id UUID REFERENCES site_visits(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reservation_id UUID REFERENCES property_reservations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS follow_up_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS internal_notes TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS deals_site_visit_idx ON deals(site_visit_id);
CREATE INDEX IF NOT EXISTS deals_reservation_idx ON deals(reservation_id);
