-- An approved creative brief contains no stock, supplier or pricing fields.
-- A shared placement always pins the receiving project's own matching asset.
CREATE TABLE workspace.product_brief (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL,
    sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    brand_color text NOT NULL CHECK (brand_color ~ '^#[0-9A-F]{6}$'),
    packaging text NOT NULL CHECK (length(packaging) BETWEEN 1 AND 300),
    approved_claims jsonb NOT NULL CHECK (jsonb_typeof(approved_claims) = 'array' AND jsonb_array_length(approved_claims) BETWEEN 1 AND 12),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE workspace.product_placement (
    id uuid PRIMARY KEY,
    brief_id uuid NOT NULL REFERENCES workspace.product_brief(id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL,
    image_id uuid NOT NULL,
    image_revision bigint NOT NULL CHECK (image_revision > 0),
    image_sha256 text NOT NULL CHECK (image_sha256 ~ '^[a-f0-9]{64}$'),
    input_hash text NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    withdrawn_at timestamptz,
    withdrawn_by uuid,
    CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL))
);
CREATE INDEX product_placement_active ON workspace.product_placement(project_id,created_at DESC,id) WHERE withdrawn_at IS NULL;
CREATE INDEX product_placement_origin ON workspace.product_placement(brief_id) WHERE withdrawn_at IS NULL;
GRANT SELECT,INSERT ON workspace.product_brief,workspace.product_placement TO glowloom_app;
GRANT UPDATE (withdrawn_at,withdrawn_by) ON workspace.product_placement TO glowloom_app;
