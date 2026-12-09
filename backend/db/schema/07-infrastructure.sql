\ir idempotency-table.sql
\ir outbox-table.sql

\ir outbox-failures.sql

CREATE TABLE infra.processed_event (
    service_owner text NOT NULL DEFAULT infra.runtime_owner() CHECK (service_owner IN ('legacy','identity','creation','media','execution')),
    id uuid NOT NULL,
    consumer text NOT NULL,
    event_id uuid NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL
);
