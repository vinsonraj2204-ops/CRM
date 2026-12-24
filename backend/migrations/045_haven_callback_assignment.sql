ALTER TABLE notifications
    DROP CONSTRAINT notifications_kind_check,
    ADD CONSTRAINT notifications_kind_check
        CHECK (kind IN (
            'new_lead', 'new_conversation', 'site_visit', 'customer_message',
            'property_reservation', 'customer_assistance', 'callback_request'
        )),
    ADD COLUMN callback_request_id TEXT;

CREATE UNIQUE INDEX notifications_callback_request_id_idx
    ON notifications (callback_request_id)
    WHERE callback_request_id IS NOT NULL;

CREATE TABLE callback_assignment_email_deliveries (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    notification_id BIGINT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    assigned_to UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_type TEXT NOT NULL CHECK (recipient_type IN ('employee', 'customer')),
    recipient_email TEXT NOT NULL,
    payload JSONB NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'submitted', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_expires_at TIMESTAMPTZ,
    submitted_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (notification_id, assigned_to, recipient_type)
);

CREATE INDEX callback_assignment_email_retry_idx
    ON callback_assignment_email_deliveries (next_attempt_at, id)
    WHERE status IN ('pending', 'failed', 'sending');
