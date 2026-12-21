CREATE TABLE telegram_team_site_visit_notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    site_visit_id UUID NOT NULL UNIQUE REFERENCES site_visits(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    error_code TEXT,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ
);

CREATE INDEX telegram_team_site_visit_notifications_pending_idx
    ON telegram_team_site_visit_notifications (status, next_attempt_at, id);

CREATE TABLE telegram_team_site_visit_notification_deliveries (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    notification_id BIGINT NOT NULL
        REFERENCES telegram_team_site_visit_notifications(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    telegram_message_id TEXT,
    error_code TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    UNIQUE (notification_id, user_id)
);

CREATE INDEX telegram_team_site_visit_notification_deliveries_retry_idx
    ON telegram_team_site_visit_notification_deliveries (notification_id, status, updated_at);
