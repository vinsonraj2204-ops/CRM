CREATE TABLE property_reservations (
    id UUID PRIMARY KEY,
    lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
    property_id UUID NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
    deal_id UUID REFERENCES deals(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    reservation_date DATE NOT NULL,
    amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
    payment_status TEXT NOT NULL DEFAULT 'Pending'
        CHECK (payment_status IN ('Pending', 'Partially paid', 'Paid', 'Refunded')),
    expires_on DATE NOT NULL,
    assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'Pending'
        CHECK (status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed', 'Expired', 'Cancelled')),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (expires_on >= reservation_date)
);

CREATE UNIQUE INDEX property_reservations_one_active_per_property
    ON property_reservations (property_id)
    WHERE status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed');
CREATE INDEX property_reservations_status_date_idx ON property_reservations (status, reservation_date DESC);
CREATE INDEX property_reservations_lead_idx ON property_reservations (lead_id);
CREATE INDEX property_reservations_assigned_idx ON property_reservations (assigned_to, reservation_date);

CREATE TABLE property_reservation_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reservation_id UUID NOT NULL REFERENCES property_reservations(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('created', 'updated', 'status_changed', 'payment_changed', 'expired')),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX property_reservation_history_reservation_idx
    ON property_reservation_history (reservation_id, created_at, id);
