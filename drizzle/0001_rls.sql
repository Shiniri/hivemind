ALTER TABLE "memories" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "memories" ALTER COLUMN "embedding" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "memories_owner_visibility_kind_idx" ON "memories" USING btree ("owner_agent_id","visibility","kind");--> statement-breakpoint
-- Custom part (hand-written): roles, access functions, grants. Must precede the policies.
-- Roles are cluster-wide, so creation is idempotent (main and test databases share them).
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hivemind_app') THEN
    CREATE ROLE hivemind_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'hivemind_consolidator') THEN
    CREATE ROLE hivemind_consolidator LOGIN BYPASSRLS;
  END IF;
END $$;--> statement-breakpoint
CREATE FUNCTION current_agent_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.agent_id', true), '')::uuid
$$;--> statement-breakpoint
CREATE FUNCTION memory_readable(vis visibility, owner uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.agents a
    WHERE a.id = public.current_agent_id() AND a.revoked_at IS NULL
      AND ((vis = 'private' AND owner = a.id AND a.can_read_private)
        OR (vis = 'shared' AND a.can_read_shared))
  )
$$;--> statement-breakpoint
CREATE FUNCTION memory_writable(vis visibility, owner uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.agents a
    WHERE a.id = public.current_agent_id() AND a.revoked_at IS NULL AND owner = a.id
      AND ((vis = 'private' AND a.can_write_private)
        OR (vis = 'shared' AND a.can_write_shared))
  )
$$;--> statement-breakpoint
-- Runs as the table owner (bypasses RLS), so it filters by memory_readable itself.
-- Leaves updated_at alone: a recall is not a change for the consolidation run.
CREATE FUNCTION record_recalls(ids uuid[]) RETURNS integer LANGUAGE sql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  WITH bumped AS (
    UPDATE memories SET recall_count = recall_count + 1, last_recalled_at = now()
    WHERE id = ANY(ids) AND memory_readable(visibility, owner_agent_id)
    RETURNING 1
  )
  SELECT count(*)::integer FROM bumped
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION record_recalls(uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record_recalls(uuid[]) TO hivemind_app;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO hivemind_app, hivemind_consolidator;--> statement-breakpoint
GRANT SELECT ON agents TO hivemind_app, hivemind_consolidator;--> statement-breakpoint
GRANT SELECT, INSERT ON memories TO hivemind_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON memories TO hivemind_consolidator;--> statement-breakpoint
CREATE POLICY "memories_select" ON "memories" AS PERMISSIVE FOR SELECT TO "hivemind_app" USING (memory_readable("memories"."visibility", "memories"."owner_agent_id"));--> statement-breakpoint
CREATE POLICY "memories_insert" ON "memories" AS PERMISSIVE FOR INSERT TO "hivemind_app" WITH CHECK (memory_writable("memories"."visibility", "memories"."owner_agent_id"));