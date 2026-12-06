-- Moves the admin check off user_metadata and onto app_metadata.
--
-- user_metadata is writable by the user it belongs to: any signed-in account can
-- call supabase.auth.updateUser({ data: { role: 'admin' } }) with the public anon
-- key and is_admin() would then return true for them. 16 policies across leads,
-- tasks, appointments, lead_activities and email_templates grant access via
-- "OR is_admin()", so that was a path to every record. app_metadata can only be
-- written with the service role.
--
-- Also pins search_path (Supabase linter 0011 on SECURITY DEFINER functions) and
-- drops the hardcoded email allowlist, which made two addresses admin on every
-- deployment of this software.
--
-- RUN THE BACKFILL FIRST:  npx tsx scripts/backfill_app_metadata.ts --apply
-- Without it app_metadata is empty and this function returns false for everyone,
-- which locks every admin out of their own workspace.
--
-- Role matching below is intentionally unchanged from the previous version, so this
-- migration moves where the fact lives without changing who is an admin.

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  claims jsonb := auth.jwt();
  tier   text  := claims -> 'app_metadata' ->> 'permission_tier';
  role   text  := lower(coalesce(claims -> 'app_metadata' ->> 'role', ''));
BEGIN
  RETURN tier = 'admin'
     OR role LIKE '%admin%'
     OR role LIKE '%general manager%'
     OR role LIKE '%supervisor%'
     OR role LIKE '%director%';
END;
$$;

-- Supabase linters 0028/0029 flag this function as reachable at
-- /rest/v1/rpc/is_admin. Every policy in create_rls_policies.sql is declared
-- TO authenticated, so revoking anon does not affect policy evaluation.
-- This is the one statement to drop if anything misbehaves after applying.
REVOKE EXECUTE ON FUNCTION public.is_admin() FROM anon;
