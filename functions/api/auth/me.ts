import type { Env } from '../../../server/env';
import { readSessionUser } from '../../../server/auth';
import { json } from '../../../server/http';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const user = await readSessionUser(request, env);
    return json({ user });
  } catch {
    return json({ user: null });
  }
};
