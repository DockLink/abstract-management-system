-- Module 4 completion
--   GEN-03 / DEC-05: delivery tracking on email_logs (Resend message id, attempts)
--   DEC-09: SQL function that flags accepted-but-unregistered abstracts, scheduled
--           daily with Supabase pg_cron when the extension is available.

-- AlterTable
ALTER TABLE "email_logs" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastAttemptAt" TIMESTAMP(3),
ADD COLUMN     "providerMessageId" TEXT;

-- CreateIndex
CREATE INDEX "email_logs_eventId_status_idx" ON "email_logs"("eventId", "status");

-- DEC-09: flag accepted abstracts whose presenting author has not registered by
-- the registration due date (events.settings.decisions.registrationDueAt, else
-- events.registrationCloseAt). Mirrors lib/services/decisions/flagging.ts.
-- Timestamps are stored as UTC "timestamp without time zone" (Prisma default).
CREATE OR REPLACE FUNCTION public.ams_flag_unregistered_submissions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  flagged integer;
BEGIN
  WITH due AS (
    SELECT e.id AS event_id,
           COALESCE(
             ((e.settings -> 'decisions' ->> 'registrationDueAt')::timestamptz AT TIME ZONE 'UTC'),
             e."registrationCloseAt"
           ) AS due_at
      FROM events e
     WHERE e."deletedAt" IS NULL
  )
  UPDATE submissions s
     SET "registrationFlaggedAt" = (now() AT TIME ZONE 'UTC'),
         "updatedAt" = (now() AT TIME ZONE 'UTC')
    FROM due
   WHERE s."eventId" = due.event_id
     AND due.due_at IS NOT NULL
     AND due.due_at < (now() AT TIME ZONE 'UTC')
     AND s.status = 'ACCEPTED'
     AND s."deletedAt" IS NULL
     AND s."registrationFlaggedAt" IS NULL;

  GET DIAGNOSTICS flagged = ROW_COUNT;
  RETURN flagged;
END;
$$;

-- Only the database owner / service role may run it.
REVOKE ALL ON FUNCTION public.ams_flag_unregistered_submissions() FROM PUBLIC;

-- Schedule daily at 18:35 UTC (00:05 Asia/Colombo). Skipped silently where
-- pg_cron is not installable (plain Postgres, Prisma shadow database).
DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron not available (%); DEC-09 flagging will not be scheduled', SQLERRM;
    RETURN;
  END;

  BEGIN
    EXECUTE $cron$
      SELECT cron.schedule(
        'ams-flag-unregistered-submissions',
        '35 18 * * *',
        'SELECT public.ams_flag_unregistered_submissions()'
      )
    $cron$;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Could not schedule DEC-09 flagging job (%)', SQLERRM;
  END;
END;
$$;
