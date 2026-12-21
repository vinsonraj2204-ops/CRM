CREATE TABLE calendar_events (
    id UUID PRIMARY KEY,
    title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 180),
    description TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL DEFAULT 'Meeting'
        CHECK (event_type IN ('Meeting', 'Follow-up', 'Other')),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata' CHECK (timezone = 'Asia/Kolkata'),
    assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
    property_id UUID REFERENCES properties(id) ON DELETE SET NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at)
);

CREATE INDEX calendar_events_starts_idx ON calendar_events (starts_at);
CREATE INDEX calendar_events_assigned_starts_idx ON calendar_events (assigned_to, starts_at);
