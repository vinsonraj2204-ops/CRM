CREATE TABLE users (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'employee')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE properties (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    property_type TEXT NOT NULL,
    transaction_type TEXT NOT NULL CHECK (transaction_type IN ('sale', 'rent')),
    location TEXT NOT NULL,
    city TEXT NOT NULL,
    full_address TEXT NOT NULL,
    price NUMERIC(14, 2) NOT NULL CHECK (price >= 0),
    bhk SMALLINT CHECK (bhk BETWEEN 0 AND 20),
    bedrooms SMALLINT CHECK (bedrooms BETWEEN 0 AND 20),
    bathrooms NUMERIC(3, 1) CHECK (bathrooms BETWEEN 0 AND 20),
    square_feet INTEGER CHECK (square_feet >= 0),
    description TEXT NOT NULL DEFAULT '',
    amenities JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(amenities) = 'array'),
    images JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(images) = 'array'),
    furnishing TEXT NOT NULL DEFAULT 'Unfurnished',
    availability TEXT NOT NULL DEFAULT 'Available'
        CHECK (availability IN ('Available', 'Reserved', 'Pending', 'Sold', 'Rented')),
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    archived_at TIMESTAMPTZ
);

CREATE INDEX properties_active_status_idx ON properties (availability, city) WHERE archived_at IS NULL;

CREATE TABLE leads (
    id UUID PRIMARY KEY,
    customer_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    phone_normalized TEXT NOT NULL UNIQUE,
    email TEXT,
    email_normalized TEXT UNIQUE,
    property_id UUID REFERENCES properties(id) ON DELETE SET NULL,
    source TEXT NOT NULL DEFAULT 'CRM',
    status TEXT NOT NULL DEFAULT 'New'
        CHECK (status IN ('New', 'Contacted', 'Qualified', 'Site Visit Scheduled', 'Converted', 'Lost')),
    budget NUMERIC(14, 2) CHECK (budget >= 0),
    requirements JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(requirements) = 'object'),
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX leads_status_created_idx ON leads (status, created_at DESC);

CREATE TABLE site_visits (
    id UUID PRIMARY KEY,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
    property_id UUID NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
    starts_at TIMESTAMPTZ NOT NULL,
    timezone TEXT NOT NULL,
    customer_location TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'CRM',
    status TEXT NOT NULL DEFAULT 'Pending confirmation'
        CHECK (status IN ('Pending confirmation', 'Confirmed', 'Completed', 'Cancelled', 'Rescheduled')),
    notes TEXT NOT NULL DEFAULT '',
    conversation_id TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (lead_id, property_id, starts_at)
);

CREATE INDEX site_visits_starts_idx ON site_visits (starts_at);

CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    channel TEXT NOT NULL DEFAULT 'web',
    control_mode TEXT NOT NULL DEFAULT 'ai' CHECK (control_mode IN ('ai', 'human')),
    control_version INTEGER NOT NULL DEFAULT 1,
    waiting_for_employee BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE chat_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    external_id TEXT UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('customer', 'assistant', 'employee')),
    sender_name TEXT,
    content TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX chat_messages_conversation_idx ON chat_messages (conversation_id, id);
