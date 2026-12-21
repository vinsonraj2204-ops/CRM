ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_phone_normalized_key;
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_email_normalized_key;

CREATE UNIQUE INDEX IF NOT EXISTS lead_identities_channel_external_idx
    ON lead_identities(channel, external_id);
