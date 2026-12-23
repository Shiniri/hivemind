CREATE TYPE "public"."consolidation_run_status" AS ENUM('running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TABLE "consolidation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" "consolidation_run_status" DEFAULT 'running' NOT NULL,
	"counts" jsonb,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "recall_count_snapshot" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "last_confirmed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Custom part (hand-written).
GRANT SELECT, INSERT, UPDATE ON consolidation_runs TO hivemind_consolidator;--> statement-breakpoint
-- Lets save_memory record that the user restated a preference without UPDATE rights.
CREATE FUNCTION confirm_preference(memory_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  UPDATE memories SET last_confirmed_at = now()
  WHERE id = memory_id AND kind = 'preference' AND memory_readable(visibility, owner_agent_id)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION confirm_preference(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION confirm_preference(uuid) TO hivemind_app;
