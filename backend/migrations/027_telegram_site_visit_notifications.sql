ALTER TABLE site_visits
    DROP CONSTRAINT site_visits_status_check;

ALTER TABLE site_visits
    ADD CONSTRAINT site_visits_status_check
        CHECK (status IN (
            'Pending Assignment', 'Pending Confirmation', 'Assigned',
            'Confirmed', 'Completed', 'Cancelled', 'Rescheduled'
        ));

CREATE TABLE telegram_site_visit_notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    site_visit_id UUID NOT NULL REFERENCES site_visits(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'request_received', 'confirmed', 'rescheduled', 'cancelled',
        'assigned', 'reassigned', 'unassigned'
    )),
    event_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'not_linked', 'cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    telegram_chat_id TEXT,
    telegram_message_id TEXT,
    error_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ
);

CREATE INDEX telegram_site_visit_notifications_pending_idx
    ON telegram_site_visit_notifications (status, created_at, id);

CREATE INDEX telegram_site_visit_notifications_visit_idx
    ON telegram_site_visit_notifications (site_visit_id, created_at DESC);
