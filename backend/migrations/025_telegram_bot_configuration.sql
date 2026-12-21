CREATE TABLE telegram_bot_configuration (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    token_encrypted TEXT NOT NULL,
    webhook_secret_encrypted TEXT NOT NULL,
    token_masked TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    bot_username TEXT,
    bot_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('connecting', 'connected', 'error')),
    last_verified_at TIMESTAMPTZ,
    last_error_code TEXT,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE lead_identities
    ADD COLUMN metadata JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(metadata) = 'object');
