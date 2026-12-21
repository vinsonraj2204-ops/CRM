CREATE TABLE telegram_verification_limits (
    chat_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose = 'customer_data'),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (chat_id, purpose)
);
