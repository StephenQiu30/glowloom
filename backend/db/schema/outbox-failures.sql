CREATE TABLE infra.outbox_dead_letter (
    service_owner text NOT NULL DEFAULT infra.runtime_owner() CHECK (service_owner IN ('legacy','identity','creation','media','execution')),
    event_id uuid NOT NULL,
    event_create_time timestamptz NOT NULL,
    topic text NOT NULL,
    partition_key text NOT NULL,
    payload jsonb NOT NULL,
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    attempt_count integer NOT NULL CHECK (attempt_count > 0),
    error_class text NOT NULL,
    failed_at timestamptz NOT NULL,
    replayed_at timestamptz,
    PRIMARY KEY (service_owner, event_id, event_create_time)
);

CREATE TABLE infra.outbox_dead_letter_audit (
    service_owner text NOT NULL DEFAULT infra.runtime_owner() CHECK (service_owner IN ('legacy','identity','creation','media','execution')),
    id uuid NOT NULL,
    PRIMARY KEY (service_owner, id),
    event_id uuid NOT NULL,
    event_create_time timestamptz NOT NULL,
    operator_id uuid NOT NULL,
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    created_at timestamptz NOT NULL DEFAULT now()
);
