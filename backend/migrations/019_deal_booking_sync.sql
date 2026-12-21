ALTER TABLE deals DROP CONSTRAINT IF EXISTS deals_stage_check;
ALTER TABLE deals ADD CONSTRAINT deals_stage_check CHECK (
    stage IN (
        'New', 'Qualified', 'Site Visit', 'Negotiation',
        'Booked', 'Won', 'Closed Won', 'Lost'
    )
);

WITH recovered AS (
    SELECT DISTINCT ON (c.lead_id)
           c.lead_id,
           cm.sender_name
    FROM public.conversations c
    JOIN public.chat_messages cm ON cm.conversation_id = c.id
    WHERE cm.role = 'customer'
      AND cm.sender_name IS NOT NULL
      AND btrim(cm.sender_name) <> ''
      AND lower(btrim(cm.sender_name)) NOT IN (
          'new customer', 'customer inquiry', 'customer enquiry',
          'anonymous customer', 'anonymous', 'name not provided'
      )
    ORDER BY c.lead_id, cm.occurred_at DESC, cm.id DESC
)
UPDATE public.leads l
SET customer_name = recovered.sender_name,
    updated_at = NOW()
FROM recovered
WHERE recovered.lead_id = l.id
  AND (
      l.customer_name IN (
          'New customer', 'Customer Inquiry', 'Customer Enquiry',
          'Anonymous Customer', 'Name not provided'
      )
      OR l.customer_name IS NULL
  );

UPDATE public.leads l
SET property_id = v.property_id,
    updated_at = NOW()
FROM (
    SELECT DISTINCT ON (lead_id) lead_id, property_id
    FROM public.site_visits
    WHERE property_id IS NOT NULL
    ORDER BY lead_id, created_at DESC
) v
WHERE l.id = v.lead_id
  AND l.property_id IS NULL;
