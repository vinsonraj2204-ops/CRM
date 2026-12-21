ALTER TABLE site_visits
    ADD COLUMN customer_chat_token_hash TEXT,
    ADD COLUMN chat_requested_at TIMESTAMPTZ;
