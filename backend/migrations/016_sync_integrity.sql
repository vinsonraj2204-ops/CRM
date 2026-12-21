CREATE UNIQUE INDEX IF NOT EXISTS notifications_customer_assistance_conversation_idx
    ON notifications (conversation_id)
    WHERE kind = 'customer_assistance';

CREATE UNIQUE INDEX IF NOT EXISTS deals_lead_property_active_idx
    ON deals (lead_id, property_id)
    WHERE stage IN ('Negotiation', 'Booked');
