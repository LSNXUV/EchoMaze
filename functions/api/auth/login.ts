import { isAuthConfigured, type Env } from '../../../server/env';
import { buildOAuthCookie, encodeOAuthState, randomToken, sha256Base64Url } from '../../../server/auth';
import { publicOrigin, safeNextPath } from '../../../server/http';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const next = safeNextPath(url.searchParams.get('next'));
  if (!env.DB || !isAuthConfigured(env)) {
    return new Response(null, {
      status: 302,
      headers: { Location: `${next}?auth=failed`, 'Cache-Control': 'no-store' },
    });
  }

  const state = randomToken(24);
  const codeVerifier = randomToken(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const redirectUri = `${publicOrigin(request, env)}/api/auth/callback`;

  const googleAuthUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  googleAuthUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID!.trim());
  googleAuthUrl.searchParams.set('redirect_uri', redirectUri);
  googleAuthUrl.searchParams.set('response_type', 'code');
  googleAuthUrl.searchParams.set('scope', 'openid email profile');
  googleAuthUrl.searchParams.set('state', state);
  googleAuthUrl.searchParams.set('code_challenge', codeChallenge);
  googleAuthUrl.searchParams.set('code_challenge_method', 'S256');
  googleAuthUrl.searchParams.set('prompt', 'select_account');

  const cookie = buildOAuthCookie(request, encodeOAuthState({ state, codeVerifier, next }));
  return new Response(null, {
    status: 302,
    headers: {
      Location: googleAuthUrl.toString(),
      'Set-Cookie': cookie,
      'Cache-Control': 'no-store',
    },
  });
};
