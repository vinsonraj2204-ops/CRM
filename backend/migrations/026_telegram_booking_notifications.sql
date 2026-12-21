CREATE TABLE telegram_account_link_tokens (
    token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    reservation_id UUID NOT NULL REFERENCES property_reservations(id) ON DELETE CASCADE,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    telegram_chat_id TEXT,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (used_at IS NULL OR telegram_chat_id IS NOT NULL)
);

CREATE INDEX telegram_account_link_tokens_reservation_idx
    ON telegram_account_link_tokens (reservation_id, created_at DESC);

CREATE UNIQUE INDEX lead_identities_one_verified_telegram_per_lead_idx
    ON lead_identities (lead_id)
    WHERE channel = 'telegram' AND metadata->>'verified' = 'true';

CREATE TABLE telegram_booking_notifications (
    reservation_id UUID PRIMARY KEY REFERENCES property_reservations(id) ON DELETE CASCADE,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'not_linked', 'cancelled')),
    telegram_chat_id TEXT,
    telegram_message_id TEXT,
    error_code TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ
);

CREATE INDEX telegram_booking_notifications_lead_idx
    ON telegram_booking_notifications (lead_id, status, created_at DESC);
