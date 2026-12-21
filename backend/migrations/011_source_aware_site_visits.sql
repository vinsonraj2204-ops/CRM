ALTER TABLE site_visits
    ALTER COLUMN property_id DROP NOT NULL,
    ADD COLUMN property_source TEXT NOT NULL DEFAULT 'CRM',
    ADD COLUMN source_property_id TEXT,
    ADD COLUMN property_snapshot JSONB;

UPDATE site_visits
SET source_property_id = property_id::text
WHERE source_property_id IS NULL;

ALTER TABLE site_visits
    ALTER COLUMN source_property_id SET NOT NULL,
    ADD CONSTRAINT site_visits_property_source_check
        CHECK (
            (property_source = 'CRM' AND property_id IS NOT NULL)
            OR (property_source = 'LOCAL_AI' AND property_id IS NULL)
        );

CREATE UNIQUE INDEX site_visits_source_identity_idx
    ON site_visits (lead_id, property_source, source_property_id, starts_at);
