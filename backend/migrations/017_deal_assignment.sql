ALTER TABLE deals
    ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS deals_assigned_stage_idx
    ON deals (assigned_to, stage, created_at DESC);
