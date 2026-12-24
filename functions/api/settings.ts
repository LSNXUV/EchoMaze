import type { Env } from '../../server/env';
import { requireUser } from '../../server/auth';
import { errorJson, json } from '../../server/http';
import { ensureActiveSettings } from '../../server/settings';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;

  try {
    const { row } = await ensureActiveSettings(auth.db);
    return json({
      $id: row.id,
      payload: row.payload,
      revision: Number(row.revision),
      score_epoch: Number(row.score_epoch),
      media_revision: Number(row.media_revision),
      updated_by: row.updated_by,
      $updatedAt: row.updated_at,
    });
  } catch (error) {
    return errorJson(500, (error as Error).message);
  }
};
