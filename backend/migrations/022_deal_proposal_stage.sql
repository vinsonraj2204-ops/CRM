ALTER TABLE deals DROP CONSTRAINT IF EXISTS deals_stage_check;
ALTER TABLE deals ADD CONSTRAINT deals_stage_check CHECK (
    stage IN (
        'New', 'Qualified', 'Site Visit', 'Proposal',
        'Negotiation', 'Booked', 'Won', 'Closed Won', 'Lost'
    )
);
