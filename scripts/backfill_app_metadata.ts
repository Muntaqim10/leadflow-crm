/**
 * One-off, additive backfill: copies each auth user's role and permission_tier from
 * user_metadata into app_metadata.
 *
 * Why: user_metadata is writable by the user it belongs to (supabase.auth.updateUser
 * with the public anon key), so authorization must never read it. app_metadata can
 * only be written with the service role. This populates app_metadata BEFORE
 * is_admin() and getCallerAuth() start reading it, so nobody — including you — loses
 * access at the moment of the switch.
 *
 * Writes nothing to user_metadata and removes nothing, so it is safe to re-run.
 * Prints user ids rather than email addresses.
 *
 * Uses the Auth Admin REST API with raw fetch rather than @supabase/supabase-js:
 * createClient() pulls in realtime-js, which needs a WebSocket that bare Node 20
 * does not provide, and none of this needs a realtime connection.
 *
 *   npx tsx scripts/backfill_app_metadata.ts            # dry run, reports only
 *   npx tsx scripts/backfill_app_metadata.ts --apply    # writes app_metadata
 */
import dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const apply = process.argv.includes('--apply');

if (!url || !serviceKey) {
  console.error('Need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local');
  process.exit(1);
}

const headers = {
  apikey: serviceKey,
  Authorization: `Bearer ${serviceKey}`,
  'Content-Type': 'application/json',
};

type Meta = Record<string, unknown>;
interface AuthUser {
  id: string;
  user_metadata?: Meta;
  app_metadata?: Meta;
}

/**
 * Deliberately identical to the mapping getPermissionTier() in
 * src/app/api/users/route.ts has always used. This backfill must not change who is
 * an admin, only where that fact is stored.
 */
function tierFor(role: string, metaTier?: string): 'admin' | 'sales' | 'read_only' {
  if (metaTier === 'admin' || metaTier === 'sales' || metaTier === 'read_only') return metaTier;
  const r = (role || '').toLowerCase();
  if (r.includes('general manager') || r.includes('admin') || r.includes('supervisor') || r.includes('director')) {
    return 'admin';
  }
  if (r.includes('read') || r.includes('viewer') || r.includes('guest')) return 'read_only';
  return 'sales';
}

async function listPage(page: number): Promise<AuthUser[]> {
  const res = await fetch(`${url}/auth/v1/admin/users?page=${page}&per_page=200`, { headers });
  if (!res.ok) throw new Error(`listUsers page ${page}: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { users?: AuthUser[] };
  return body.users ?? [];
}

async function setAppMetadata(id: string, app_metadata: Meta): Promise<void> {
  const res = await fetch(`${url}/auth/v1/admin/users/${id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ app_metadata }),
  });
  if (!res.ok) throw new Error(`update ${id}: ${res.status} ${await res.text()}`);
}

async function main() {
  let scanned = 0;
  const planned: Array<{ id: string; role: string; tier: string; app_metadata: Meta }> = [];

  for (let page = 1; ; page++) {
    const users = await listPage(page);
    if (users.length === 0) break;

    for (const u of users) {
      scanned++;
      const um = u.user_metadata ?? {};
      const am = u.app_metadata ?? {};
      const role = String(um.role ?? 'Sales Agent');
      const tier = tierFor(role, um.permission_tier as string | undefined);

      if (am.role === role && am.permission_tier === tier) continue;
      planned.push({ id: u.id, role, tier, app_metadata: { ...am, role, permission_tier: tier } });
    }

    if (users.length < 200) break;
  }

  console.log(`${scanned} user(s) scanned; ${planned.length} need app_metadata.`);
  for (const p of planned) console.log(`  ${p.id}  role=${p.role}  tier=${p.tier}`);

  if (!apply) {
    console.log('Dry run — re-run with --apply to write.');
    return;
  }

  for (const p of planned) await setAppMetadata(p.id, p.app_metadata);
  console.log(`Applied to ${planned.length} user(s).`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
