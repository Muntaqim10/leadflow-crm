import { NextResponse } from 'next/server';
import { getSupabaseClient } from '@/lib/db';
import { cookies } from 'next/headers';
import crypto from 'crypto';
import { rateLimit } from '@/lib/rate-limit';

function inviteMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  try {
    const { email, password, name, role, inviteCode } = await request.json();
    if (!email || !password || !name) {
      return NextResponse.json({ error: 'Email, password, and name are required' }, { status: 400 });
    }

    const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';
    const isAllowed = await rateLimit(`signup_${ip}`, 3, 3600); // 3 attempts per hour
    if (!isAllowed) {
      return NextResponse.json({ error: 'Too many signup attempts. Please try again later.' }, { status: 429 });
    }

    // Signup is gated. SIGNUP_INVITE_CODE must be set AND match, and the check fails
    // closed: with the variable unset there is no self-service signup at all, which is
    // the right default for software sold to individual hotel properties. Both
    // /api/auth/signup and /api/auth/register arrive here, since register re-exports
    // POST from this file, so this one gate covers both URLs.
    const expectedInvite = process.env.SIGNUP_INVITE_CODE;
    if (!expectedInvite) {
      return NextResponse.json(
        { error: 'Self-service signup is disabled. Ask an administrator to create your account.' },
        { status: 403 }
      );
    }
    if (typeof inviteCode !== 'string' || !inviteMatches(inviteCode, expectedInvite)) {
      return NextResponse.json({ error: 'That invite code is not valid.' }, { status: 403 });
    }

    const supabase = await getSupabaseClient(true); // Need service role to bypass RLS for inserting user

    if (!supabase) {
      return NextResponse.json({ error: 'Supabase client not initialized' }, { status: 500 });
    }

    const defaultRole = 'Sales Agent';
    let authData: any = null;
    let authError: any = null;

    // Strategy A: If SUPABASE_SERVICE_ROLE_KEY is present, use Admin API
    const hasServiceRoleKey = !!(process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.SUPABASE_SERVICE_ROLE_KEY.length > 20);
    if (hasServiceRoleKey) {
      try {
        const adminSupabase = await getSupabaseClient(true);
        if (adminSupabase?.auth?.admin) {
          const res = await adminSupabase.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
              name,
            }
          });
          authData = res.data;
          authError = res.error;
        }
      } catch (err: any) {
        console.warn('Admin createUser failed, falling back to public signup:', err.message);
      }
    }

    // Strategy B: Fallback to standard client signUp
    if (!authData?.user || authError) {
      const anonSupabase = await getSupabaseClient(false);
      if (!anonSupabase) {
        return NextResponse.json({ error: 'Supabase client not initialized' }, { status: 500 });
      }

      const res = await anonSupabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            name,
          }
        }
      });

      if (res.error) {
        console.error('Signup error:', res.error);
        return NextResponse.json({ error: res.error.message }, { status: 400 });
      }
      authData = res.data;
    }

    const userId = authData?.user?.id;
    if (!userId) {
      return NextResponse.json({ error: 'Failed to create account. Please try again.' }, { status: 500 });
    }

    // 2. Insert/Upsert into our public users table
    const serviceDb = await getSupabaseClient(true);
    if (serviceDb) {
      try {
        await serviceDb.from('users').upsert({
          id: userId,
          name,
          role: defaultRole,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        });
      } catch (dbErr) {
        console.error('Error inserting user into DB:', dbErr);
      }

      // Authorization reads app_metadata, which only the service role can write.
      // Neither signup strategy above can set it, so stamp it here. A self-service
      // signup is always a non-admin Sales Agent; the `role` field in the request
      // body is deliberately ignored.
      try {
        if (serviceDb.auth?.admin) {
          await serviceDb.auth.admin.updateUserById(userId, {
            app_metadata: { role: defaultRole, permission_tier: 'sales' },
          });
        }
      } catch (metaErr) {
        console.error('Error stamping app_metadata on new user:', metaErr);
      }
    }

    // 3. Log the user in to retrieve an active session
    let session = authData?.session || null;
    if (!session) {
      const anonClient = await getSupabaseClient(false);
      if (anonClient) {
        const { data: loginData } = await anonClient.auth.signInWithPassword({
          email,
          password
        });
        session = loginData?.session || null;
      }
    }

    // Deliberately no fabricated session here. A previous version minted
    // `access_token: 'active_session_' + userId` when no real session came back and set
    // it as the auth_token cookie. src/proxy.ts accepts that, because it only checks
    // the cookie is present and never that it is valid, while every getCallerAuth()
    // check rejects it — a signup that looks successful and then 401s on every
    // request. With no real session we return session: null and the client sends the
    // user to sign in instead.

    const response = NextResponse.json({ success: true, session });

    if (session?.access_token) {
      response.cookies.set('auth_token', session.access_token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: 60 * 60 * 24 * 7 // 1 week
      });
    }

    return response;
  } catch (error: any) {
    const correlationId = crypto.randomUUID();
    console.error(`[Error ${correlationId}] Signup exception::`, error);
    return NextResponse.json({ error: 'An unexpected server error occurred.', correlationId }, { status: 500 });
  }
}
