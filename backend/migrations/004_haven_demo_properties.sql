ALTER TABLE public.properties
    ADD COLUMN property_code TEXT,
    ADD COLUMN is_demo BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN demo_source TEXT;

CREATE UNIQUE INDEX properties_property_code_unique_idx
    ON public.properties (property_code)
    WHERE property_code IS NOT NULL;
