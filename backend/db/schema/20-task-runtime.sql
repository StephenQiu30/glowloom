-- Durable business tasks.
CREATE TABLE infra.task_work (
    service_owner text NOT NULL DEFAULT infra.runtime_owner() CHECK (service_owner IN ('legacy','identity','creation','media','execution')),
    kind text NOT NULL,
    business_id text NOT NULL,
    next_run_at timestamptz NOT NULL,
    owner text,
    epoch bigint NOT NULL DEFAULT 0,
    lease_until timestamptz,
    attempt integer NOT NULL DEFAULT 0,
    reference jsonb NOT NULL DEFAULT 'null',
    failures integer NOT NULL DEFAULT 0,
    failed_at timestamptz,
    stop_requested_at timestamptz,
    completed_at timestamptz,
    PRIMARY KEY (service_owner, kind, business_id),
    CHECK (kind <> '' AND business_id <> ''),
    CHECK ((owner IS NULL) = (lease_until IS NULL))
);
CREATE INDEX task_work_due ON infra.task_work (kind, next_run_at) WHERE completed_at IS NULL AND failed_at IS NULL;

-- Exactly one cursor for each periodic business sweep. Restarting a process
-- never resets its due time. The worker checks existing expiries on first claim.
INSERT INTO infra.task_work (kind,business_id,next_run_at) VALUES
 ('maintenance.outbox','periodic',now()),
 ('maintenance.inbox','periodic',now()),
 ('catalog.price_sync','periodic',now()),
 -- Content deletion remains disabled until an operator explicitly enables it.
 ('workspace.retention','periodic','infinity'),
 ('operation.quote_expiry','periodic',now());

-- Administrator trials previously kept their owner-scoped state in external
-- execution history. This is the business record for new local trial requests.
CREATE TABLE operation.development_trial (
 id text PRIMARY KEY,
 input jsonb NOT NULL,
 state jsonb NOT NULL,
 phase text NOT NULL CHECK(phase IN ('ready','dispatching','poll','done')),
 generation bigint NOT NULL DEFAULT 1,
 polls integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON infra.task_work, operation.development_trial TO glowloom_app;

-- A resumed batch acknowledges failures observed before the operator reopened admission.
ALTER TABLE operation.batch ADD COLUMN resumed_at timestamptz;
GRANT SELECT(resumed_at), UPDATE(resumed_at) ON operation.batch TO glowloom_app;

-- Agent conversation history columns & service_public_messages are defined inline in CREATE SCHEMA agent above.

-- Transfer output attempt facts.
CREATE TABLE media.transfer_output_attempt (
  job_id uuid NOT NULL,
  item_index integer NOT NULL,
  output_attempt integer NOT NULL CHECK (output_attempt > 0),
  work_intent_id uuid UNIQUE REFERENCES media.storage_work_intent(id),
  frozen bytea NOT NULL CHECK (octet_length(frozen) BETWEEN 2 AND 1048576),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, item_index, output_attempt),
  FOREIGN KEY (job_id, item_index) REFERENCES media.transfer_item(job_id, item_index)
);
ALTER TABLE media.transfer_object ADD CONSTRAINT transfer_object_output_attempt_fkey
  FOREIGN KEY (job_id, item_index, output_attempt) REFERENCES media.transfer_output_attempt(job_id, item_index, output_attempt);
CREATE FUNCTION media.reject_transfer_output_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'transfer physical output identity is append-only' USING ERRCODE = '42501';
END $$;

CREATE TRIGGER transfer_output_attempt_immutable BEFORE UPDATE OR DELETE ON media.transfer_output_attempt
FOR EACH ROW EXECUTE FUNCTION media.reject_transfer_output_mutation();

CREATE FUNCTION media.protect_transfer_object_attempt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.job_id, NEW.item_index, NEW.output_attempt, NEW.rendition_kind, NEW.source_location_id,
         NEW.source_object_key, NEW.target_location_id, NEW.target_object_key, NEW.content_type)
     IS DISTINCT FROM
     ROW(OLD.job_id, OLD.item_index, OLD.output_attempt, OLD.rendition_kind, OLD.source_location_id,
         OLD.source_object_key, OLD.target_location_id, OLD.target_object_key, OLD.content_type)
     OR (OLD.byte_size IS NOT NULL AND NEW.byte_size IS DISTINCT FROM OLD.byte_size)
     OR (OLD.sha256 IS NOT NULL AND NEW.sha256 IS DISTINCT FROM OLD.sha256)
     OR (OLD.source_verified AND NOT NEW.source_verified)
     OR (OLD.write_started AND NOT NEW.write_started)
     OR (OLD.status = 'removed' AND NEW.status <> 'removed')
     OR (OLD.status = 'verified' AND NEW.status NOT IN ('verified','removed')) THEN
    RAISE EXCEPTION 'transfer object identity and receipts cannot regress' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER transfer_object_attempt_immutable BEFORE UPDATE ON media.transfer_object
FOR EACH ROW EXECUTE FUNCTION media.protect_transfer_object_attempt();

GRANT SELECT, INSERT ON media.transfer_output_attempt TO glowloom_app;
-- No UPDATE is granted on output_attempt, frozen physical identity or work IDs.
ALTER TABLE billing.reservation ADD COLUMN cap_at_quote boolean NOT NULL DEFAULT false;
ALTER TABLE billing.reservation ADD COLUMN whole_credits boolean NOT NULL DEFAULT false;
ALTER TABLE operation.provider_call ADD COLUMN procurement_cost_micros bigint CHECK (procurement_cost_micros >= 0);
GRANT UPDATE (procurement_cost_micros) ON operation.provider_call TO glowloom_app;
