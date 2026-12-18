-- Public supplier rate references. Executable price versions remain reviewed per model.
CREATE TABLE catalog.model_price_preset (
    adapter_key text NOT NULL,
    provider_model_id text NOT NULL,
    currency text NOT NULL CHECK (currency IN ('CNY', 'USD')),
    source_url text NOT NULL CHECK (source_url LIKE 'https://%'),
    reference_lines jsonb NOT NULL CHECK (jsonb_typeof(reference_lines) = 'array' AND jsonb_array_length(reference_lines) > 0),
    official_price jsonb CHECK (official_price IS NULL OR jsonb_typeof(official_price) = 'object'),
    official_price_observed_on date,
    gateway_text_tariff jsonb CHECK (gateway_text_tariff IS NULL OR jsonb_typeof(gateway_text_tariff) = 'object'),
    gateway_media_tariff jsonb CHECK (gateway_media_tariff IS NULL OR jsonb_typeof(gateway_media_tariff) = 'object'),
    unit text,
    rule jsonb,
    executable_until date,
    quick_onboarding jsonb CHECK (quick_onboarding IS NULL OR (currency = 'CNY' AND jsonb_typeof(quick_onboarding) = 'object')),
    video_estimate jsonb CHECK (video_estimate IS NULL OR (currency = 'CNY' AND jsonb_typeof(video_estimate) = 'object')),
    PRIMARY KEY (adapter_key, provider_model_id),
    CHECK ((official_price IS NULL) = (official_price_observed_on IS NULL)),
    CHECK (executable_until IS NULL OR unit IS NOT NULL),
    CHECK ((unit IS NULL AND rule IS NULL) OR
           (unit IN ('per_image', 'per_1k_tokens', 'per_1k_chars', 'per_second') AND unit IS NOT NULL AND rule IS NOT NULL AND jsonb_typeof(rule) = 'object'))
);
GRANT SELECT ON catalog.model_price_preset TO glowloom_app;

-- Starter selections reference public catalogues only. Credentials are provisioned separately.
CREATE TABLE catalog.starter_model (
    adapter_key text NOT NULL,
    provider_model_id text NOT NULL,
    ordinal integer NOT NULL UNIQUE CHECK (ordinal > 0),
    PRIMARY KEY (adapter_key, provider_model_id),
    FOREIGN KEY (adapter_key, provider_model_id) REFERENCES catalog.model_price_preset
);
GRANT SELECT ON catalog.starter_model TO glowloom_app;

-- Dated public conversion references for seeding new CNY-denominated quotes.
-- Each issued model price freezes its selected rate independently.
CREATE TABLE catalog.currency_conversion_reference (
    currency text NOT NULL CHECK (currency = 'USD'),
    observed_on date NOT NULL,
    rate_to_cny numeric(12,6) NOT NULL CHECK (rate_to_cny > 0),
    source_url text NOT NULL CHECK (source_url LIKE 'https://%'),
    PRIMARY KEY (currency, observed_on)
);
GRANT SELECT ON catalog.currency_conversion_reference TO glowloom_app;

-- Public-source pricing snapshots are proposals; only reviewed price_rule_version rows bill.
CREATE TABLE catalog.model_price_candidate (
    id uuid PRIMARY KEY,
    adapter_key text NOT NULL CHECK (adapter_key ~ '^[a-z0-9_-]{1,64}$'),
    provider_model_id text NOT NULL CHECK (btrim(provider_model_id) <> '' AND length(provider_model_id) <= 256),
    source_url text NOT NULL CHECK (source_url LIKE 'https://%' AND length(source_url) <= 2048),
    source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
    parser_version text NOT NULL CHECK (btrim(parser_version) <> '' AND length(parser_version) <= 64),
    source_fetched_at timestamptz NOT NULL,
    currency character(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    unit text,
    rule jsonb,
    source_pricing jsonb NOT NULL CHECK (jsonb_typeof(source_pricing) = 'object'),
    status text NOT NULL CHECK (status IN ('pending_review', 'needs_review', 'published', 'rejected')),
    published_price_version_id uuid REFERENCES catalog.price_rule_version(id),
    reviewed_by uuid REFERENCES identity."user"(id),
    reviewed_at timestamptz,
    create_time timestamptz NOT NULL DEFAULT now(),
    UNIQUE (adapter_key, provider_model_id, source_hash, parser_version),
    CHECK ((unit IS NULL AND rule IS NULL) OR
           (unit IS NOT NULL AND unit IN ('per_image', 'per_second', 'per_request', 'per_1k_tokens', 'per_1k_chars') AND
            (rule IS NULL OR jsonb_typeof(rule) = 'object'))),
    CHECK (
      (status = 'pending_review' AND unit IS NOT NULL AND rule IS NOT NULL AND published_price_version_id IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
      (status = 'needs_review' AND published_price_version_id IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
      (status = 'published' AND unit IS NOT NULL AND rule IS NOT NULL AND published_price_version_id IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL) OR
      (status = 'rejected' AND published_price_version_id IS NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    )
);
CREATE INDEX model_price_candidate_model_recent
    ON catalog.model_price_candidate (adapter_key, provider_model_id, source_fetched_at DESC, id DESC);
CREATE INDEX model_price_candidate_review_queue
    ON catalog.model_price_candidate (source_fetched_at DESC, id DESC)
    WHERE status IN ('pending_review', 'needs_review');
GRANT SELECT, INSERT, UPDATE ON catalog.model_price_candidate TO glowloom_app;

-- Public model candidates are immutable snapshots of a provider preset version.
CREATE TABLE catalog.model_preset (
    preset_version_id uuid NOT NULL REFERENCES catalog.provider_preset_version(id),
    model_key text NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    payload jsonb NOT NULL,
    content_hash text NOT NULL,
    PRIMARY KEY (preset_version_id, model_key),
    UNIQUE (preset_version_id, ordinal),
    CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text)<=65536),
    CHECK (payload->>'key'=model_key AND length(model_key) BETWEEN 1 AND 64),
    CHECK (content_hash=encode(sha256(convert_to(payload::text,'UTF8')),'hex'))
);
-- Distinct versions retain their snapshots. Dynamic selectors have no fixed upstream ID.
CREATE UNIQUE INDEX model_preset_upstream_capability
    ON catalog.model_preset (preset_version_id, (payload->>'adapter_key'),
        (payload->>'provider_model_id'), (payload->>'capability'))
    WHERE nullif(payload->>'provider_model_id','') IS NOT NULL;
CREATE FUNCTION catalog.guard_model_preset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'model preset snapshots are immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER model_preset_immutable BEFORE UPDATE OR DELETE ON catalog.model_preset
FOR EACH ROW EXECUTE FUNCTION catalog.guard_model_preset();
GRANT SELECT,INSERT ON catalog.model_preset TO glowloom_app;

-- An offline review binds exact upstream snapshots to one stable product.
-- Matching a display name, a model family, or a provider prefix is insufficient.
CREATE TABLE catalog.model_equivalence (
    preset_version_id uuid NOT NULL,
    model_key text NOT NULL,
    logical_name text NOT NULL CHECK (logical_name=btrim(logical_name) AND length(logical_name) BETWEEN 1 AND 160),
    evidence text NOT NULL CHECK (length(btrim(evidence))>0),
    PRIMARY KEY (preset_version_id,model_key),
    FOREIGN KEY (preset_version_id,model_key) REFERENCES catalog.model_preset(preset_version_id,model_key)
);
CREATE TRIGGER model_equivalence_immutable BEFORE UPDATE OR DELETE ON catalog.model_equivalence
FOR EACH ROW EXECUTE FUNCTION catalog.guard_model_preset();
GRANT SELECT ON catalog.model_equivalence TO glowloom_app,glowloom_execution;
