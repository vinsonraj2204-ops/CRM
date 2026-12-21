ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE leads ADD CONSTRAINT leads_status_check CHECK (
    status IN (
        'New', 'Contacted', 'Qualified', 'Site Visit Scheduled', 'Site Visit',
        'Negotiation', 'Booked', 'Closed Won', 'Converted', 'Lost'
    )
);

CREATE TABLE deals (
    id UUID PRIMARY KEY,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
    property_id UUID NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
    amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
    stage TEXT NOT NULL DEFAULT 'Negotiation'
        CHECK (stage IN ('Negotiation', 'Booked', 'Closed Won', 'Lost')),
    expected_close_date DATE,
    notes TEXT NOT NULL DEFAULT '',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX deals_stage_created_idx ON deals (stage, created_at DESC);
CREATE INDEX deals_lead_idx ON deals (lead_id);
CREATE INDEX deals_property_idx ON deals (property_id);
