CREATE TABLE telegram_customer_sessions (
    chat_id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'stopped')),
    stopped_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (status = 'stopped' AND stopped_at IS NOT NULL)
        OR (status = 'active' AND stopped_at IS NULL)
    )
);
