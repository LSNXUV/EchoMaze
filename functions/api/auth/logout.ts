import type { Env } from '../../../server/env';
import { clearSessionCookie, deleteSessionFromRequest } from '../../../server/auth';
import { assertSameOrigin, json } from '../../../server/http';

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  if (env.DB) {
    try {
      await deleteSessionFromRequest(request, env.DB);
    } catch {
      // Clear the client cookie even if the session row is already gone.
    }
  }
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(request) });
};
