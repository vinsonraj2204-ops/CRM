ALTER TABLE leads
    ADD COLUMN assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN assigned_at TIMESTAMPTZ;

CREATE INDEX leads_assigned_updated_idx
    ON leads (assigned_to, updated_at DESC)
    WHERE assigned_to IS NOT NULL;
