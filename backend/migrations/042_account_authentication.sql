ALTER TABLE users
    ADD COLUMN IF NOT EXISTS phone TEXT,
    ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS auth_version INTEGER NOT NULL DEFAULT 0
        CHECK (auth_version >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_normalized_unique_idx
    ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS auth_email_otps (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('email_verification', 'password_reset')),
    code_digest CHAR(64) NOT NULL,
    attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS auth_email_otps_lookup_idx
    ON auth_email_otps (email, purpose, created_at DESC)
    WHERE consumed_at IS NULL;
