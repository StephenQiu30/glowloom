CREATE TABLE billing.budget (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    limit_micros bigint NOT NULL,
    reserved_micros bigint DEFAULT 0 NOT NULL,
    settled_micros bigint DEFAULT 0 NOT NULL,
    is_overrun boolean DEFAULT false NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    update_by uuid,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT budget_limit_micros_check CHECK ((limit_micros >= 0)),
    CONSTRAINT budget_reserved_micros_check CHECK ((reserved_micros >= 0)),
    CONSTRAINT budget_revision_check CHECK ((revision > 0)),
    CONSTRAINT budget_settled_micros_check CHECK ((settled_micros >= 0)),
    CONSTRAINT ck_budget_balance CHECK ((is_overrun OR ((reserved_micros + settled_micros) <= limit_micros)))
);

CREATE TABLE billing.ledger_entry (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_type text NOT NULL,
    amount_micros bigint NOT NULL,
    operation_id uuid,
    episode_id uuid,
    shot_id uuid,
    model_key text,
    region text,
    orig_currency character(3),
    orig_amount_micros bigint,
    fx_rate numeric(12,6),
    note text DEFAULT ''::text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    create_by uuid,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT ledger_entry_entry_type_check CHECK ((entry_type = ANY (ARRAY['reserve'::text, 'settle'::text, 'release'::text, 'adjust'::text, 'budget_change'::text, 'provider_overage'::text])))
);

CREATE TABLE billing.reservation (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    amount_micros bigint NOT NULL,
    status text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT reservation_amount_micros_check CHECK ((amount_micros >= 0)),
    CONSTRAINT reservation_status_check CHECK ((status = ANY (ARRAY['held'::text, 'settled'::text, 'released'::text])))
);
