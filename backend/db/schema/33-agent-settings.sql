CREATE TABLE agent_business.reminder_settings (
    actor_id uuid PRIMARY KEY REFERENCES identity."user"(id) ON DELETE CASCADE,
    reference_video boolean NOT NULL,
    model_change boolean NOT NULL,
    credit_mode text NOT NULL CHECK (credit_mode IN ('threshold', 'off')),
    credit_threshold integer NOT NULL CHECK (credit_threshold > 0),
    revision bigint NOT NULL CHECK (revision > 0)
);

GRANT SELECT, INSERT, UPDATE ON agent_business.reminder_settings TO glowloom_app;
