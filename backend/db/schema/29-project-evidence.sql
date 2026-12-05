-- Shared project decisions are append-only. The owning project lock serializes
-- revision assignment and the active decision limit for each project.
CREATE TABLE workspace.project_memory_revision (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
    shot_id uuid CHECK (shot_id IS NULL OR shot_id <> '00000000-0000-0000-0000-000000000000'),
    key text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 48),
    revision bigint NOT NULL CHECK (revision > 0),
    statement text NOT NULL CHECK (char_length(statement) <= 512),
    withdrawn boolean NOT NULL,
    confirmed_by uuid NOT NULL,
    confirmed_at timestamptz NOT NULL,
    request_id uuid NOT NULL,
    CHECK (withdrawn = (statement = '')),
    UNIQUE (project_id, confirmed_by, request_id)
);

CREATE UNIQUE INDEX project_memory_slot_revision
    ON workspace.project_memory_revision (project_id, shot_id, key, revision DESC) NULLS NOT DISTINCT;

GRANT SELECT,INSERT ON TABLE workspace.project_memory_revision TO glowloom_app;

-- Derived, versioned excerpts of verified adopted script objects.
CREATE TABLE workspace.script_evidence_index (
    project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
    version_id uuid NOT NULL,
    PRIMARY KEY (project_id,version_id)
);
CREATE TABLE workspace.script_evidence_chunk (
    project_id uuid NOT NULL,
    version_id uuid NOT NULL,
    source_id uuid NOT NULL,
    part integer NOT NULL CHECK (part BETWEEN 1 AND 10000),
    start_pos bigint NOT NULL CHECK (start_pos >= 0),
    end_pos bigint NOT NULL CHECK (end_pos > start_pos),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1200),
    PRIMARY KEY (project_id,version_id,source_id,part),
    FOREIGN KEY (project_id,version_id) REFERENCES workspace.script_evidence_index(project_id,version_id) ON DELETE CASCADE
);
GRANT SELECT,INSERT,DELETE ON workspace.script_evidence_index TO glowloom_app;
GRANT SELECT,INSERT ON workspace.script_evidence_chunk TO glowloom_app;

-- Explicit use of a project library text. Only the editor-selected, processed
-- version is visible. Version identifiers also distinguish a new grant after revocation.
CREATE TABLE workspace.project_text_source (
    id uuid PRIMARY KEY REFERENCES media.library_item(id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
    candidate_version_id uuid,
    published_version_id uuid,
    withdrawn boolean NOT NULL DEFAULT false,
    CHECK (NOT withdrawn OR published_version_id IS NULL)
);
CREATE INDEX project_text_sources_by_project ON workspace.project_text_source(project_id,id);
CREATE TABLE workspace.project_text_version (
    id uuid PRIMARY KEY,
    source_id uuid NOT NULL REFERENCES workspace.project_text_source(id) ON DELETE CASCADE,
    asset_revision bigint NOT NULL CHECK (asset_revision>0),
    content_hash text NOT NULL CHECK (length(content_hash)=64),
    parser_version smallint NOT NULL DEFAULT 1 CHECK (parser_version>0),
    title text NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','indexing','ready','failed')),
    failure text NOT NULL DEFAULT '',
    attempt integer NOT NULL DEFAULT 1 CHECK (attempt>0),
    requested_by uuid NOT NULL REFERENCES identity."user"(id),
    UNIQUE (source_id,id)
);
ALTER TABLE workspace.project_text_source
    ADD FOREIGN KEY (id,candidate_version_id) REFERENCES workspace.project_text_version(source_id,id) DEFERRABLE INITIALLY DEFERRED,
    ADD FOREIGN KEY (id,published_version_id) REFERENCES workspace.project_text_version(source_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE workspace.project_text_chunk (
    version_id uuid NOT NULL REFERENCES workspace.project_text_version(id) ON DELETE CASCADE,
    part integer NOT NULL CHECK (part>0),
    start_pos integer NOT NULL CHECK (start_pos>=0),
    end_pos integer NOT NULL CHECK (end_pos>start_pos),
    body text NOT NULL CHECK (length(body)=end_pos-start_pos AND length(body)<=1200),
    PRIMARY KEY(version_id,part)
);
CREATE TABLE workspace.project_text_command (
    project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL REFERENCES identity."user"(id),
    request_key uuid NOT NULL,
    request_hash text NOT NULL CHECK (length(request_hash)=64),
    response jsonb NOT NULL,
    PRIMARY KEY(project_id,actor_id,request_key)
);
GRANT SELECT,INSERT,UPDATE ON workspace.project_text_source,workspace.project_text_version TO glowloom_app;
GRANT SELECT,INSERT,DELETE ON workspace.project_text_chunk TO glowloom_app;
GRANT SELECT,INSERT ON workspace.project_text_command TO glowloom_app;

-- Retire derived excerpts on withdrawal or replacement. The bounded current
-- candidate and published version are the only versions whose text is retained.
CREATE FUNCTION workspace.prune_project_text_chunks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM workspace.project_text_chunk c USING workspace.project_text_version v
      WHERE c.version_id=v.id AND v.source_id=NEW.id
      AND (NEW.withdrawn OR (v.id IS DISTINCT FROM NEW.candidate_version_id AND v.id IS DISTINCT FROM NEW.published_version_id));
    RETURN NULL;
END $$;
CREATE TRIGGER prune_project_text_chunks AFTER UPDATE OF candidate_version_id,published_version_id,withdrawn ON workspace.project_text_source
    FOR EACH ROW EXECUTE FUNCTION workspace.prune_project_text_chunks();

-- A trip through the recycle bin ends the previous grant even after restore.
CREATE FUNCTION workspace.revoke_library_text_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    UPDATE workspace.project_text_source SET withdrawn=true,published_version_id=NULL,revision=revision+1
      WHERE id=OLD.id AND NOT withdrawn;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION workspace.revoke_library_text_source() FROM PUBLIC;
CREATE TRIGGER revoke_library_text_source AFTER UPDATE OF catalog_state,library_id ON media.library_item
    FOR EACH ROW WHEN (OLD.catalog_state='active' AND (NEW.catalog_state<>'active' OR NEW.library_id<>OLD.library_id))
    EXECUTE FUNCTION workspace.revoke_library_text_source();

-- Current published project evidence. This projection reads the authoritative
-- rows using the invoking role and requires consumers to authorize the project.
CREATE VIEW workspace.current_project_evidence WITH (security_invoker=true) AS
WITH adopted_script AS NOT MATERIALIZED (
    SELECT s.project_id,s.org_id,v.id,v.version_no,v.source_ids,v.source_spans
    FROM script.project_state s
    JOIN script.script_version v ON v.id=s.adopted_version_id AND v.project_id=s.project_id AND v.org_id=s.org_id
), adopted_episodes AS NOT MATERIALIZED (
    SELECT e.*
    FROM adopted_script v
    JOIN script.version_head sh ON sh.version_id=v.id AND sh.project_id=v.project_id AND sh.org_id=v.org_id
    JOIN script.episode e ON e.script_version_id=v.id AND e.split_set_id=sh.confirmed_split_set_id AND e.project_id=v.project_id AND e.org_id=v.org_id AND NOT e.is_delete
), scenes AS NOT MATERIALIZED (
    SELECT s.project_id,s.org_id,s.id,s.scene_key,s.heading,s.location_text,s.time_of_day,s.span_start,s.span_end,e.id AS episode_id,h.version_no
    FROM adopted_episodes e
    JOIN script.episode_structure h ON h.id=e.confirmed_structure_id AND h.episode_id=e.id AND h.project_id=e.project_id AND h.org_id=e.org_id
    JOIN script.scene s ON s.episode_structure_id=h.id AND s.project_id=h.project_id AND s.org_id=h.org_id
), source_rows(project_id, kind, id, revision, parent_id, part, title, body, aliases, start_pos, end_pos, position_unit, draft, identity_version) AS (
    SELECT p.id,'brief',p.id,p.revision::bigint,NULL::uuid,i,p.name,substring(p.description FROM ((i-1)*1000+1) FOR 1200),'',
        ((i-1)*1000)::bigint,least((i-1)*1000+1200,length(p.description))::bigint,'character',false,''
    FROM workspace.project p
    CROSS JOIN LATERAL generate_series(1,least(64,greatest(1,(greatest(0,length(p.description)-200)+999)/1000))) i
    WHERE NOT p.is_delete AND p.status IN ('active','archived')
    UNION ALL
    SELECT m.project_id,CASE WHEN m.shot_id IS NULL THEN 'decision' ELSE 'shot_decision' END,
        m.id,m.revision,m.shot_id,1,m.key,m.statement,'',NULL,NULL,'',false,m.id::text
    FROM (SELECT DISTINCT ON (project_id,shot_id,key) * FROM workspace.project_memory_revision ORDER BY project_id,shot_id,key,revision DESC) m
    WHERE NOT m.withdrawn AND (m.shot_id IS NULL OR EXISTS (
        SELECT 1 FROM canvas.node n JOIN canvas.document d ON d.id=n.document_id AND NOT d.is_delete
        WHERE d.project_id=m.project_id AND NOT n.is_delete AND n.node_type='storyboard'
          AND n.config#>'{storyboard,shots}' @> jsonb_build_array(jsonb_build_object('id',m.shot_id::text))
    ))
    UNION ALL
    SELECT d.project_id,'canvas_node',n.id,n.content_version,d.id,i,n.title,substring(coalesce(n.config->>'text','') FROM ((i-1)*1000+1) FOR 1200),
        n.node_type,((i-1)*1000)::bigint,least((i-1)*1000+1200,length(coalesce(n.config->>'text','')))::bigint,'character',false,''
    FROM canvas.node n JOIN canvas.document d ON d.id=n.document_id AND NOT d.is_delete
    CROSS JOIN LATERAL generate_series(1,least(64,greatest(1,(greatest(0,length(coalesce(n.config->>'text',''))-200)+999)/1000))) i
    WHERE NOT n.is_delete
    UNION ALL
    SELECT d.project_id,'storyboard_shot',shot.id,shot.revision,n.id,i,shot.title,
        substring(shot.body FROM ((i-1)*1000+1) FOR 1200),'',
        ((i-1)*1000)::bigint,least((i-1)*1000+1200,length(shot.body))::bigint,'character',false,d.id::text
    FROM canvas.node n JOIN canvas.document d ON d.id=n.document_id AND NOT d.is_delete
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(n.config#>'{storyboard,shots}')='array'
        THEN n.config#>'{storyboard,shots}' ELSE '[]'::jsonb END) AS shot_item(value)
    CROSS JOIN LATERAL (SELECT
        CASE WHEN pg_input_is_valid(shot_item.value->>'id','uuid') THEN (shot_item.value->>'id')::uuid END AS id,
        CASE WHEN pg_input_is_valid(shot_item.value->>'revision','bigint') THEN (shot_item.value->>'revision')::bigint END AS revision,
        shot_item.value->>'title' AS title,
        concat_ws(E'\n',shot_item.value->>'action',shot_item.value->>'dialogue',shot_item.value->>'camera',shot_item.value->>'sound') AS body
    ) shot
    CROSS JOIN LATERAL generate_series(1,least(12,greatest(1,(greatest(0,length(shot.body)-200)+999)/1000))) i
    WHERE NOT n.is_delete AND n.node_type='storyboard' AND shot.id IS NOT NULL AND shot.revision>0 AND shot.title IS NOT NULL
    UNION ALL
    SELECT s.project_id,'script_source',s.source_lineage_id,s.source_revision,v.id,coalesce(c.part,1),s.title,coalesce(c.body,''),s.source_kind,
        c.start_pos,c.end_pos,CASE WHEN c.part IS NULL THEN '' ELSE 'character' END,false,s.id::text
    FROM adopted_script v
    JOIN script.script_source s ON s.project_id=v.project_id AND s.org_id=v.org_id AND s.id=ANY(v.source_ids) AND s.status IN ('ready','completed')
    LEFT JOIN workspace.script_evidence_chunk c ON c.project_id=s.project_id AND c.version_id=v.id AND c.source_id=s.id
    UNION ALL
    SELECT s.project_id,'project_text',s.id,v.asset_revision,l.id,c.part,v.title,c.body,'',
        c.start_pos::bigint,c.end_pos::bigint,'character',false,v.id::text
    FROM workspace.project_text_source s
    JOIN workspace.project_text_version v ON v.source_id=s.id AND v.id=s.published_version_id AND v.status='ready'
    JOIN workspace.project_text_chunk c ON c.version_id=v.id
    JOIN media.library_item i ON i.id=s.id AND i.catalog_state='active' AND i.plain_text IS NOT NULL AND i.purged_at IS NULL
    JOIN media.library l ON l.id=i.library_id AND l.kind='project' AND l.project_id=s.project_id
    JOIN workspace.project p ON p.id=s.project_id AND p.org_id=l.org_id AND NOT p.is_delete
    WHERE NOT s.withdrawn
    UNION ALL
    SELECT e.project_id,'episode',e.id,e.revision,e.script_version_id,1,e.title,'',jsonb_build_array('第'||e.seq_no||'集')::text,
        e.span_start::bigint,e.span_end::bigint,'character',false,e.split_set_id::text FROM adopted_episodes e
    UNION ALL
    SELECT e.project_id,'episode_passage',e.id,e.revision,e.script_version_id,passage.part,e.title,passage.body,'',
        passage.start_pos,passage.end_pos,'character',false,e.split_set_id::text
    FROM adopted_episodes e
    JOIN adopted_script v ON v.id=e.script_version_id AND v.project_id=e.project_id
    CROSS JOIN LATERAL (
        SELECT row_number() OVER (ORDER BY source.position,c.part)::integer AS part,
            cut.lo AS start_pos,cut.hi AS end_pos,
            substring(c.body FROM (cut.lo-source."start"-c.start_pos+1)::integer FOR (cut.hi-cut.lo)::integer) AS body
        FROM jsonb_to_recordset(v.source_spans) AS source(source_id uuid,position integer,"start" bigint,"end" bigint)
        JOIN workspace.script_evidence_chunk c ON c.project_id=v.project_id AND c.version_id=v.id AND c.source_id=source.source_id
        CROSS JOIN LATERAL (SELECT greatest(e.span_start,source."start"+c.start_pos) AS lo,
            least(e.span_end,source."end",source."start"+c.end_pos) AS hi) cut
        WHERE cut.lo < cut.hi
    ) passage
    UNION ALL
    SELECT s.project_id,'scene',s.scene_key,s.version_no,s.episode_id,1,s.heading,concat_ws(' ',s.location_text,s.time_of_day),'',
        s.span_start::bigint,s.span_end::bigint,'character',false,s.id::text FROM scenes s
    UNION ALL
    SELECT s.project_id,'script_line',l.id,s.version_no,s.scene_key,1,s.heading,left(l.content,1200),'',
        l.span_start::bigint,l.span_end::bigint,'character',false,l.id::text
    FROM scenes s JOIN script.action_line l ON l.scene_id=s.id AND l.project_id=s.project_id AND l.org_id=s.org_id
    UNION ALL
    SELECT s.project_id,'script_line',l.id,s.version_no,s.scene_key,1,concat_ws(' · ',s.heading,l.speaker_text),left(l.content,1200),l.kind,
        l.span_start::bigint,l.span_end::bigint,'character',false,l.id::text
    FROM scenes s JOIN script.dialogue_line l ON l.scene_id=s.id AND l.project_id=s.project_id AND l.org_id=s.org_id
    UNION ALL
    SELECT e.project_id,'character',e.id,v.version_no,NULL,1,coalesce(v.content->>'name',''),left(coalesce(v.content->>'description',''),1200),
        CASE WHEN jsonb_typeof(v.content->'aliases')='array' THEN v.content->>'aliases' ELSE '' END,NULL,NULL,'',false,v.id::text
    FROM bible."character" e JOIN bible.character_version v ON v.id=e.confirmed_version_id AND v.entry_id=e.id AND v.project_id=e.project_id AND v.org_id=e.org_id
    WHERE NOT e.is_delete AND e.redirect_id IS NULL
    UNION ALL
    SELECT e.project_id,'location',e.id,v.version_no,NULL,1,coalesce(v.content->>'name',''),left(concat_ws(' ',v.content->>'description',v.content->>'prompt'),1200),
        CASE WHEN jsonb_typeof(v.content->'aliases')='array' THEN v.content->>'aliases' ELSE '' END,NULL,NULL,'',false,v.id::text
    FROM bible.location e JOIN bible.location_version v ON v.id=e.confirmed_version_id AND v.entry_id=e.id AND v.project_id=e.project_id AND v.org_id=e.org_id WHERE NOT e.is_delete
    UNION ALL
    SELECT e.project_id,'prop',e.id,v.version_no,NULL,1,coalesce(v.content->>'name',''),left(concat_ws(' ',v.content->>'description',v.content->>'prompt'),1200),
        CASE WHEN jsonb_typeof(v.content->'aliases')='array' THEN v.content->>'aliases' ELSE '' END,NULL,NULL,'',false,v.id::text
    FROM bible.prop e JOIN bible.prop_version v ON v.id=e.confirmed_version_id AND v.entry_id=e.id AND v.project_id=e.project_id AND v.org_id=e.org_id WHERE NOT e.is_delete
    UNION ALL
    SELECT a.project_id,'media',a.id,a.revision::bigint,NULL,1,left(a.file_name,512),'',a.kind,NULL,NULL,'',false,coalesce(a.sha256,'')
    FROM media.media_asset a WHERE a.project_id IS NOT NULL AND a.status='ready' AND NOT a.is_delete AND a.moderation_status='passed' AND NOT a.contains_real_person AND a.consent_record_id IS NULL
    UNION ALL
    SELECT j.project_id,'transcript',j.id,j.revision,a.id,c.n::integer,left(a.file_name,512),left(c.elem->>'text',1200),a.kind,
        (c.elem->>'start_ms')::bigint,(c.elem->>'end_ms')::bigint,'millisecond',true,j.result_sha256
    FROM mediatool.transcription_job j
    JOIN canvas.document d ON d.id=j.canvas_id AND d.project_id=j.project_id AND NOT d.is_delete
    JOIN canvas.node n ON n.id=j.node_id AND n.document_id=d.id AND NOT n.is_delete
    JOIN media.media_asset a ON a.project_id=j.project_id AND a.id::text=j.frozen#>>'{input,asset_id}'
        AND a.revision::text=j.frozen#>>'{input,revision}' AND a.sha256=j.frozen#>>'{input,sha256}'
        AND d.revision=j.source_revision AND n.ref_type='media_asset' AND n.ref_id=a.id AND n.node_type=a.kind
        AND a.kind=j.frozen#>>'{input,kind}' AND a.status='ready' AND NOT a.is_delete AND a.moderation_status='passed' AND NOT a.contains_real_person AND a.consent_record_id IS NULL
    CROSS JOIN LATERAL jsonb_array_elements(j.result->'segments') WITH ORDINALITY AS c(elem,n)
    WHERE j.status='succeeded' AND j.inference_state='terminal' AND j.result_sha256 IS NOT NULL
)
SELECT project_id,kind,id,revision,parent_id,part,title,coalesce(body,'') AS excerpt,coalesce(aliases,'') AS aliases,
    start_pos,end_pos,position_unit,draft,
    encode(sha256(convert_to(jsonb_build_array(kind,id,revision,parent_id,part,title,body,aliases,start_pos,end_pos,position_unit,draft,identity_version)::text,'UTF8')),'hex') AS version
FROM source_rows;

GRANT SELECT ON workspace.current_project_evidence TO glowloom_app;

-- Policy presence authorizes a bounded, project-specific external embedding route.
CREATE TABLE workspace.evidence_semantic_policy (
    project_id uuid PRIMARY KEY REFERENCES workspace.project(id) ON DELETE CASCADE,
    budget_id uuid NOT NULL UNIQUE,
    generation uuid NOT NULL UNIQUE,
    actor_id uuid NOT NULL,
    active_release_id uuid REFERENCES ai.model(id),
    active_profile text NOT NULL DEFAULT '',
    scan_cursor text NOT NULL DEFAULT '',
    CHECK ((active_release_id IS NULL) = (active_profile = '')),
    limit_credits bigint NOT NULL CHECK (limit_credits > 0),
    enabled boolean NOT NULL DEFAULT true
);
-- The manifest tracks acknowledged Milvus writes. PostgreSQL owns the live sources and authorizations.
CREATE TABLE workspace.evidence_vector_manifest (
    vector_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES workspace.evidence_semantic_policy(project_id) ON DELETE CASCADE,
    generation uuid NOT NULL,
    release_id uuid NOT NULL REFERENCES ai.model(id),
    profile text NOT NULL,
    kind text NOT NULL,
    id uuid NOT NULL,
    part integer NOT NULL CHECK (part>0),
    version text NOT NULL CHECK (length(version)=64),
    indexed boolean NOT NULL DEFAULT false,
    UNIQUE(project_id,generation,release_id,profile,kind,id,part,version)
);
GRANT SELECT,UPDATE(active_release_id,active_profile,scan_cursor) ON workspace.evidence_semantic_policy TO glowloom_app;
GRANT SELECT,INSERT,DELETE,UPDATE(indexed) ON workspace.evidence_vector_manifest TO glowloom_app;

-- Agent shadow acknowledgements are separate from the legacy collection. The
-- same incarnation ID is used in the two disjoint external collections. Keep
-- locators even after a legacy retirement, so Agent cleanup can reconcile them.
CREATE TABLE workspace.agent_evidence_vector_manifest (
    vector_id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    org_id uuid NOT NULL,
    generation uuid NOT NULL,
    release_id uuid NOT NULL,
    profile text NOT NULL,
    kind text NOT NULL,
    id uuid NOT NULL,
    part integer NOT NULL CHECK (part>0),
    version text NOT NULL CHECK (length(version)=64),
    indexed boolean NOT NULL DEFAULT false,
    retired_at timestamptz,
    next_check_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_deleted_at timestamptz
);
CREATE INDEX agent_evidence_vector_manifest_scope ON workspace.agent_evidence_vector_manifest(project_id,generation,release_id,profile);
CREATE INDEX agent_evidence_vector_live_checks ON workspace.agent_evidence_vector_manifest(next_check_at,vector_id) WHERE retired_at IS NULL;
CREATE INDEX agent_evidence_vector_retired_checks ON workspace.agent_evidence_vector_manifest(next_check_at,vector_id) WHERE retired_at IS NOT NULL;
GRANT SELECT,INSERT,UPDATE(indexed,retired_at,next_check_at,last_deleted_at) ON workspace.agent_evidence_vector_manifest TO glowloom_app;

-- Retiring an incarnation durably schedules deletion, including FK cascades. A later
-- re-publication gets its own vector_id so old cleanup cannot remove a new write.
CREATE FUNCTION workspace.retire_evidence_vector() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO infra.task_work(kind,business_id,next_run_at,reference)
    VALUES ('project.evidence_vector_delete',OLD.vector_id::text,clock_timestamp(),to_jsonb(OLD.vector_id))
    ON CONFLICT DO NOTHING;
    UPDATE workspace.agent_evidence_vector_manifest
    SET retired_at=clock_timestamp(),next_check_at=clock_timestamp()+interval '2 minutes'
    WHERE vector_id=OLD.vector_id AND retired_at IS NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER retire_evidence_vector AFTER DELETE ON workspace.evidence_vector_manifest
    FOR EACH ROW EXECUTE FUNCTION workspace.retire_evidence_vector();
