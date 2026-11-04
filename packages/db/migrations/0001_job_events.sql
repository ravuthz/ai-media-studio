-- Publish every job change on `job_events` so the API can push live progress.
-- Payload stays small (well under NOTIFY's 8 KB limit): clients refetch details if needed.
CREATE OR REPLACE FUNCTION notify_job_event() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.progress IS NOT DISTINCT FROM OLD.progress THEN
    RETURN NEW; -- heartbeat-only update: nothing to tell clients
  END IF;
  PERFORM pg_notify('job_events', json_build_object(
    'id', NEW.id,
    'kind', NEW.kind,
    'status', NEW.status,
    'progress', NEW.progress,
    'userId', NEW.user_id,
    'projectId', NEW.project_id,
    'error', left(NEW.error, 500)
  )::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER jobs_notify AFTER INSERT OR UPDATE ON jobs
  FOR EACH ROW EXECUTE FUNCTION notify_job_event();
