CREATE TABLE audit.audit_log (
    service_owner text NOT NULL DEFAULT infra.runtime_owner() CHECK (service_owner IN ('legacy','identity','creation','media','execution')),
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid,
    actor_id uuid,
    actor_kind text NOT NULL,
    action text NOT NULL,
    object_type text NOT NULL,
    object_id text NOT NULL,
    before jsonb,
    after jsonb,
    request_id text,
    trace_id text,
    ip inet,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT audit_log_actor_kind_check CHECK ((actor_kind = ANY (ARRAY['user'::text, 'agent'::text, 'system'::text]))),
    CONSTRAINT audit_log_is_delete_check CHECK ((NOT is_delete))
)
PARTITION BY RANGE (create_time);


SET default_table_access_method = heap;
