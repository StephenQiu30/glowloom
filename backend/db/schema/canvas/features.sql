-- Canvas asset collections and preferences.
ALTER TABLE canvas.document
 ADD COLUMN asset_collection text NOT NULL DEFAULT 'current';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='canvas.document'::regclass AND conname='document_asset_collection_check') THEN
  ALTER TABLE canvas.document ADD CONSTRAINT document_asset_collection_check CHECK(asset_collection IN ('current','legacy'));
 END IF;
END $$;
CREATE TABLE canvas.asset_preference (
 actor_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 favorite boolean NOT NULL DEFAULT false,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,scope_id,document_id)
);
CREATE INDEX ix_canvas_asset_favorites ON canvas.asset_preference(actor_id,scope_id,document_id) WHERE favorite;

-- Asset-entry creation receipt.
CREATE TABLE canvas.asset_creation_receipt (
 actor_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 idem_key uuid NOT NULL,
 request_hash text NOT NULL CHECK(length(request_hash)=64),
 project_id uuid NOT NULL,
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 response_body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,idem_key)
);

-- Private canvas assistant history; generation drafts and tasks keep their owners.
CREATE TABLE canvas.assistant_session (
 id uuid PRIMARY KEY,
 canvas_id uuid NOT NULL REFERENCES canvas.document(id),
 project_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 128),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
 turns jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(turns)='array' AND jsonb_array_length(turns)<=64 AND octet_length(turns::text)<=65536),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_session_owner ON canvas.assistant_session(canvas_id,actor_id,updated_at DESC,id);

-- Private director recovery does not alter the authoritative Yjs document.
CREATE SEQUENCE canvas.director_recovery_revision AS integer NO CYCLE;
CREATE TABLE canvas.director_recovery (
 actor_id uuid NOT NULL,
 document_id uuid NOT NULL REFERENCES canvas.document(id) ON DELETE CASCADE,
 node_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 epoch uuid NOT NULL,
 base_fingerprint text NOT NULL CHECK(base_fingerprint ~ '^[0-9a-f]{64}$'),
 director jsonb NOT NULL CHECK(octet_length(director::text)<=600000),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,document_id,node_id)
);
