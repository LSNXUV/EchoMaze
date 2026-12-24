import { isAuthConfigured, type Env } from '../../../server/env';
import {
  OAUTH_COOKIE,
  buildSessionCookie,
  clearOAuthCookie,
  constantTimeEqual,
  createSession,
  decodeOAuthState,
} from '../../../server/auth';
import { parseCookies, publicOrigin, safeNextPath } from '../../../server/http';

interface GoogleTokenResponse {
  access_token?: string;
  error?: string;
}

interface GoogleUserInfo {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

function failRedirect(request: Request, next: string): Response {
  const headers = new Headers({
    Location: `${safeNextPath(next)}?auth=failed`,
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', clearOAuthCookie(request));
  return new Response(null, { status: 302, headers });
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const oauth = decodeOAuthState(parseCookies(request)[OAUTH_COOKIE]);
  const next = safeNextPath(oauth?.next);

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  if (
    error ||
    !code ||
    !state ||
    !oauth ||
    !constantTimeEqual(state, oauth.state) ||
    !env.DB ||
    !isAuthConfigured(env)
  ) {
    return failRedirect(request, next);
  }

  try {
    const redirectUri = `${publicOrigin(request, env)}/api/auth/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!.trim(),
        client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: oauth.codeVerifier,
      }),
    });
    if (!tokenRes.ok) return failRedirect(request, next);

    const tokens = (await tokenRes.json()) as GoogleTokenResponse;
    if (!tokens.access_token) return failRedirect(request, next);

    const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!profileRes.ok) return failRedirect(request, next);

    const profile = (await profileRes.json()) as GoogleUserInfo;
    if (!profile.sub || !profile.email || profile.email_verified !== true) return failRedirect(request, next);

    const userId = profile.sub.trim();
    const email = profile.email.trim().toLowerCase();
    const displayName = (profile.name?.trim() || email.split('@')[0] || '玩家').slice(0, 64);
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO users (id, email, name, is_admin, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         email = excluded.email,
         name = excluded.name,
         updated_at = excluded.updated_at`,
    )
      .bind(userId, email, displayName, now, now)
      .run();

    const sessionToken = await createSession(env.DB, userId);
    const headers = new Headers({
      Location: next,
      'Cache-Control': 'no-store',
    });
    headers.append('Set-Cookie', clearOAuthCookie(request));
    headers.append('Set-Cookie', buildSessionCookie(request, sessionToken));
    return new Response(null, { status: 302, headers });
  } catch {
    return failRedirect(request, next);
  }
};
