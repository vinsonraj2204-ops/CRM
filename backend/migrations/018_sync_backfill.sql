UPDATE public.leads l
SET budget = CASE
        WHEN l.budget IS NULL
         AND (l.requirements->>'budget') ~ '^[0-9]+([.][0-9]+)?$'
        THEN (l.requirements->>'budget')::numeric
        ELSE l.budget
    END,
    property_id = CASE
        WHEN l.property_id IS NULL
         AND l.requirements->'site_visit'->>'property_source' = 'CRM'
         AND l.requirements->'site_visit'->>'original_source_property_id' ~* '^[0-9a-f-]{36}$'
         AND EXISTS (
             SELECT 1 FROM public.properties p
             WHERE p.id::text = l.requirements->'site_visit'->>'original_source_property_id'
               AND p.archived_at IS NULL
         )
        THEN (l.requirements->'site_visit'->>'original_source_property_id')::uuid
        ELSE l.property_id
    END,
    updated_at = NOW()
WHERE l.budget IS NULL
   OR l.property_id IS NULL;
