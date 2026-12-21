CREATE TABLE crm_activity (
    id BIGSERIAL PRIMARY KEY,
    activity_key TEXT NOT NULL UNIQUE,
    employee_id UUID REFERENCES users(id) ON DELETE SET NULL,
    employee_name TEXT NOT NULL,
    action TEXT NOT NULL,
    module TEXT NOT NULL,
    record_id TEXT NOT NULL,
    customer_name TEXT,
    property_name TEXT,
    previous_status TEXT,
    new_status TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX crm_activity_created_at_idx ON crm_activity (created_at DESC);
CREATE INDEX crm_activity_employee_idx ON crm_activity (employee_id, created_at DESC);
