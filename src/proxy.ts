import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';

// rateLimit() uses Upstash when configured and falls back to an in-memory map
// when Redis errors, so a Redis outage degrades limiting instead of 500ing
// every auth and email request.
const tooMany = (msg: string) => NextResponse.json({ error: msg }, { status: 429 });

export default async function proxy(request: NextRequest) {
  const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';
  const path = request.nextUrl.pathname;

  // 1. Rate limiting
  if (path === '/api/auth/login' || path === '/api/auth/signup' || path === '/api/auth/register') {
    if (!(await rateLimit(`auth_${ip}`, 5, 60))) return tooMany('Too many authentication attempts, please try again later.');
  }
  if (path === '/api/auth/forgot-password') {
    if (!(await rateLimit(`reset_${ip}`, 3, 3600))) return tooMany('Too many reset attempts, please try again later.');
  }
  if (path.startsWith('/api/email/')) {
    if (!(await rateLimit(`email_${ip}`, 10, 60))) return tooMany('Too many email requests, please try again later.');
  }

  // 2. Auth Protection for API Routes
  if (path.startsWith('/api/')) {
    // Exclude public auth routes and generic endpoints
    if (path.startsWith('/api/auth/') || path.startsWith('/api/cron/') || path === '/api/messages/webhook') {
      // Allow auth routes to proceed. Cron routes verify CRON_SECRET and the Twilio
      // webhook verifies X-Twilio-Signature, since neither can carry a session cookie.
    } else {
      const token = request.cookies.get('auth_token')?.value;

      if (!token) {
        return NextResponse.json(
          { error: 'Unauthorized' },
          { status: 401 }
        );
      }
    }
  }

  const response = NextResponse.next();

  // 3. Security Headers
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  response.headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss:;");

  // 4. CORS Configuration - Restrict if needed, usually Next.js handles this by default for same-origin, 
  // but let's ensure it doesn't allow cross-origin unless explicitly requested.
  // Not setting Access-Control-Allow-Origin defaults to same-origin.

  return response;
}

export const config = {
  matcher: '/api/:path*',
};
