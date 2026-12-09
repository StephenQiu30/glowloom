\ir canvas/graph.sql

-- Runtime writes may redact only the response payload after project retention
-- expires. Active accepted/rejected receipts and their request identity are immutable.
CREATE FUNCTION canvas.guard_save_receipt() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE'
     AND (to_jsonb(NEW)-'response_body')=(to_jsonb(OLD)-'response_body')
     AND NEW.response_body='{"retention_expired":true}'::jsonb
     AND EXISTS (
       SELECT 1 FROM canvas.document d JOIN workspace.project p ON p.id=d.project_id
       WHERE d.id=OLD.document_id AND p.is_delete AND p.purge_after<=statement_timestamp()
     ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'canvas save receipts are immutable' USING ERRCODE='42501';
END $$;

CREATE TRIGGER canvas_save_receipt_immutable BEFORE UPDATE OR DELETE ON canvas.save_receipt
FOR EACH ROW EXECUTE FUNCTION canvas.guard_save_receipt();
