ALTER TABLE tasks
    ADD COLUMN IF NOT EXISTS site_visit_id UUID REFERENCES site_visits(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS tasks_site_visit_follow_up_unique_idx
    ON tasks (site_visit_id)
    WHERE site_visit_id IS NOT NULL;
