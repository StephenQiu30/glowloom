-- Script owns the immutable human review. Bible owns names and live identity.
CREATE VIEW bible.script_labels WITH (security_invoker=true) AS
SELECT e.org_id,e.project_id,'character'::text AS kind,e.id,v.id AS version_id,
       v.content->>'name' AS name,coalesce(v.content->'aliases','[]'::jsonb) AS aliases
FROM bible."character" e JOIN bible.character_version v ON (v.org_id,v.project_id,v.entry_id,v.id)=(e.org_id,e.project_id,e.id,e.confirmed_version_id)
WHERE NOT e.is_delete AND e.redirect_id IS NULL
UNION ALL
SELECT e.org_id,e.project_id,'prop',e.id,v.id,v.content->>'name',coalesce(v.content->'aliases','[]'::jsonb)
FROM bible.prop e JOIN bible.prop_version v ON (v.org_id,v.project_id,v.entry_id,v.id)=(e.org_id,e.project_id,e.id,e.confirmed_version_id)
WHERE NOT e.is_delete
UNION ALL
SELECT e.org_id,e.project_id,'location',e.id,v.id,v.content->>'name',coalesce(v.content->'aliases','[]'::jsonb)
FROM bible.location e JOIN bible.location_version v ON (v.org_id,v.project_id,v.entry_id,v.id)=(e.org_id,e.project_id,e.id,e.confirmed_version_id)
WHERE NOT e.is_delete;

CREATE TABLE script.scene_review (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    version_id uuid NOT NULL,
    structure_id uuid NOT NULL,
    scene_key uuid NOT NULL,
    actor_id uuid NOT NULL,
    request_key uuid NOT NULL,
    request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
    parser text NOT NULL,
    context_hash text NOT NULL CHECK (context_hash ~ '^[a-f0-9]{64}$'),
    status text NOT NULL CHECK(status IN ('pending','verified','failed')),
    reason text NOT NULL,
    empty_scene boolean NOT NULL,
    reviewed jsonb NOT NULL CHECK(jsonb_typeof(reviewed)='array'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(org_id,project_id,actor_id,request_key),
    FOREIGN KEY (org_id,project_id,structure_id) REFERENCES script.episode_structure(org_id,project_id,id) ON DELETE CASCADE,
    FOREIGN KEY (structure_id,scene_key) REFERENCES script.scene(episode_structure_id,scene_key) ON DELETE CASCADE
);
CREATE INDEX scene_review_head ON script.scene_review(org_id,project_id,scene_key,revision DESC);
CREATE INDEX scene_review_project ON script.scene_review(project_id,revision DESC);

-- An explicitly rejected match is retained but never enters the confirmed set.
CREATE TABLE script.scene_occurrence (
    review_revision bigint NOT NULL REFERENCES script.scene_review(revision) ON DELETE CASCADE,
    ordinal integer NOT NULL CHECK(ordinal>0),
    kind text NOT NULL CHECK(kind IN ('character','prop','location')),
    subject_id uuid NOT NULL,
    relation text NOT NULL CHECK(relation IN ('visible','voice','mentioned','uses','holds','hands_over','learns','parent_of','siblings','spouse','allies','opposes','betrays','deceives','protects','shield_motive','revenge_motive','impersonates','identity_reveal')),
    object_id uuid,
    polarity text NOT NULL CHECK(polarity IN ('positive','negative')),
    narrative text NOT NULL CHECK(narrative IN ('present','flashback','dream','plan')),
    rejected boolean NOT NULL,
    quotes jsonb NOT NULL CHECK(jsonb_typeof(quotes)='array' AND jsonb_array_length(quotes) BETWEEN 1 AND 24),
    PRIMARY KEY(review_revision,ordinal),
    UNIQUE NULLS NOT DISTINCT (review_revision,kind,subject_id,relation,object_id,polarity,narrative)
);
CREATE INDEX scene_occurrence_subject ON script.scene_occurrence(subject_id,review_revision) WHERE NOT rejected;
CREATE INDEX scene_occurrence_object ON script.scene_occurrence(object_id,review_revision) WHERE NOT rejected AND object_id IS NOT NULL;

-- A private model receipt is usable only while the same edition, all its
-- governed heads and the last human correction remain current.
CREATE VIEW script.occurrence_revision WITH (security_invoker=true) AS
SELECT p.org_id,p.project_id,p.adopted_version_id,
    encode(sha256(convert_to(jsonb_build_array('scene-review-v1','story-track-v2',p.adopted_version_id,
      (SELECT i.ready FROM workspace.script_evidence_index i WHERE i.project_id=p.project_id AND i.version_id=p.adopted_version_id AND i.ready),
      (SELECT count(*) FROM script.episode_analysis a JOIN workspace.script_evidence_index i USING(project_id,version_id)
         WHERE a.project_id=p.project_id AND a.version_id=p.adopted_version_id AND i.ready),
      (SELECT max(r.revision) FROM script.scene_review r WHERE r.project_id=p.project_id AND r.org_id=p.org_id),
      (SELECT jsonb_agg(jsonb_build_array(e.id,e.revision,e.current_structure_id,e.confirmed_structure_id) ORDER BY e.id)
         FROM script.episode e WHERE e.org_id=p.org_id AND e.project_id=p.project_id AND NOT e.is_delete),
      (SELECT jsonb_agg(jsonb_build_array(b.kind,b.id,b.version_id) ORDER BY b.kind,b.id)
         FROM bible.script_labels b WHERE b.project_id=p.project_id AND b.org_id=p.org_id)
    )::text,'UTF8')),'hex') AS signature
FROM script.project_state p WHERE p.adopted_version_id IS NOT NULL;

GRANT SELECT ON bible.script_labels,script.occurrence_revision TO glowloom_app;
GRANT SELECT,INSERT ON script.scene_review,script.scene_occurrence TO glowloom_app;
GRANT USAGE,SELECT ON SEQUENCE script.scene_review_revision_seq TO glowloom_app;

-- PostgreSQL coalesces identical notifications within a transaction. Listeners
-- receive no manuscript, task identifiers, user identity or provider content.
CREATE FUNCTION workspace.studio_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.project_id IS NOT NULL THEN
        PERFORM pg_notify('studio_change', NEW.project_id::text || '/' || TG_ARGV[0]);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER studio_creation AFTER INSERT OR UPDATE OF state ON ai.creation FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('tasks');
CREATE TRIGGER studio_request AFTER INSERT OR UPDATE OF state ON ai.request FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('tasks');
CREATE TRIGGER studio_media AFTER INSERT OR UPDATE OF status ON media.media_asset FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('tasks');
CREATE TRIGGER studio_script AFTER INSERT OR UPDATE ON script.project_state FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('book');
CREATE TRIGGER studio_episode AFTER INSERT OR UPDATE ON script.episode FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('book');
CREATE TRIGGER studio_review AFTER INSERT ON script.scene_review FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('book');
CREATE TRIGGER studio_analysis AFTER INSERT ON script.episode_analysis FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('analysis');
CREATE TRIGGER studio_index AFTER INSERT OR UPDATE OF ready ON workspace.script_evidence_index FOR EACH ROW EXECUTE FUNCTION workspace.studio_changed('book');
