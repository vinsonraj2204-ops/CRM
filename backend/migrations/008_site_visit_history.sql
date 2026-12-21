ALTER TABLE site_visits
    ADD COLUMN assigned_to UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX site_visits_assigned_starts_idx ON site_visits (assigned_to, starts_at);

CREATE TABLE site_visit_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    site_visit_id UUID NOT NULL REFERENCES site_visits(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('created', 'status_changed', 'rescheduled', 'reassigned', 'updated')),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX site_visit_history_visit_idx ON site_visit_history (site_visit_id, created_at, id);
