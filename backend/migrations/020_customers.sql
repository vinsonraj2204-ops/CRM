CREATE TABLE IF NOT EXISTS customers (
    id UUID PRIMARY KEY,
    full_name TEXT NOT NULL,
    phone TEXT,
    phone_normalized TEXT,
    email TEXT,
    email_normalized TEXT,
    budget NUMERIC(14,2),
    customer_type TEXT,
    interested_property_id UUID REFERENCES properties(id) ON DELETE SET NULL,
    preferred_location TEXT,
    source TEXT NOT NULL DEFAULT 'AI Agent',
    status TEXT NOT NULL DEFAULT 'New',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS customers_phone_normalized_unique_idx
    ON customers(phone_normalized) WHERE phone_normalized IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customers_email_normalized_unique_idx
    ON customers(email_normalized) WHERE email_normalized IS NOT NULL;

ALTER TABLE leads
    ADD COLUMN IF NOT EXISTS customer_id UUID REFERENCES customers(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS leads_customer_idx ON leads(customer_id);

INSERT INTO customers (
    id, full_name, phone, phone_normalized, email, email_normalized,
    budget, customer_type, interested_property_id, preferred_location, source, status
)
SELECT
    gen_random_uuid(),
    l.customer_name,
    l.phone,
    l.phone_normalized,
    l.email,
    l.email_normalized,
    l.budget,
    l.requirements->>'customer_type',
    l.property_id,
    COALESCE(l.requirements->>'location', l.requirements->>'preferred_location'),
    l.source,
    CASE WHEN l.status IN ('Lost','Closed Won','Converted') THEN l.status ELSE 'Active' END
FROM leads l
WHERE l.customer_name IS NOT NULL
  AND NOT l.customer_name IN ('Name not provided','New customer','Customer Inquiry','Customer Enquiry','Anonymous Customer')
  AND (l.phone_normalized IS NOT NULL OR l.email_normalized IS NOT NULL)
ON CONFLICT DO NOTHING;

UPDATE leads l
SET customer_id = c.id
FROM customers c
WHERE l.customer_id IS NULL
  AND (
    (l.phone_normalized IS NOT NULL AND c.phone_normalized = l.phone_normalized)
    OR (l.email_normalized IS NOT NULL AND c.email_normalized = l.email_normalized)
  );
