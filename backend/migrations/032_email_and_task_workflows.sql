ALTER TABLE conversations
    ALTER COLUMN lead_id DROP NOT NULL,
    ADD COLUMN email_address TEXT,
    ADD COLUMN customer_id UUID REFERENCES customers(id) ON DELETE SET NULL;

ALTER TABLE conversations
    ADD CONSTRAINT conversations_contact_identity_check CHECK (
        lead_id IS NOT NULL
        OR customer_id IS NOT NULL
        OR (channel = 'email' AND email_address IS NOT NULL AND length(trim(email_address)) > 0)
    );

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (
    status IN ('To do', 'Accepted', 'In progress', 'Completed')
);
ALTER TABLE tasks
    ADD COLUMN assigned_by UUID REFERENCES users(id) ON DELETE SET NULL;

UPDATE tasks SET assigned_by = created_by
WHERE assigned_to IS NOT NULL AND assigned_by IS NULL;

CREATE TABLE task_notes (
    id UUID PRIMARY KEY,
    task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    author_id UUID REFERENCES users(id) ON DELETE SET NULL,
    author_name TEXT NOT NULL,
    content TEXT NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 5000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX task_notes_task_created_idx ON task_notes (task_id, created_at, id);
