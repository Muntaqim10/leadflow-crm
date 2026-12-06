import { cookies } from 'next/headers';
import { getSupabaseClient } from '@/lib/db';

export async function getCallerAuth() {
  let token: string | undefined;
  try {
    const cookieStore = await cookies();
    token = cookieStore.get('auth_token')?.value;
  } catch (e) {}

  if (!token) {
    return { isAuthenticated: false, isAdmin: false, user: null };
  }

  const supabase = await getSupabaseClient(true);
  if (!supabase?.auth?.admin) {
    return { isAuthenticated: false, isAdmin: false, user: null };
  }

  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return { isAuthenticated: false, isAdmin: false, user: null };
  }

  // Authorization reads app_metadata, never user_metadata: a user can write their
  // own user_metadata through supabase.auth.updateUser with the public anon key, so
  // trusting it here would let any account promote itself to admin. app_metadata is
  // service-role-only. This mirrors public.is_admin() in the database — the two must
  // be changed together.
  const appMeta = (user.app_metadata || {}) as Record<string, unknown>;
  const metaTier = appMeta.permission_tier as string | undefined;
  const role = String(appMeta.role || '').toLowerCase();

  const isAdmin =
    metaTier === 'admin' ||
    role.includes('admin') ||
    role.includes('general manager') ||
    role.includes('supervisor') ||
    role.includes('director');

  return {
    isAuthenticated: true,
    isAdmin,
    user
  };
}
