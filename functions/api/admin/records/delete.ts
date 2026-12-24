import type { Env } from '../../../../server/env';
import { requireAdmin } from '../../../../server/auth';
import { assertSameOrigin, errorJson, json, readJsonBody } from '../../../../server/http';
import { RUN_ID_PATTERN } from '../../../../server/runs';

interface DeleteRecordsBody {
  ids?: unknown;
}

const CHUNK_SIZE = 50;

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody<DeleteRecordsBody>(request);
  if (!body || !Array.isArray(body.ids)) {
    return errorJson(400, '无效的成绩选择');
  }

  const unique = [...new Set(body.ids.filter((value): value is string => typeof value === 'string'))];
  if (!unique.length || unique.length > 100 || unique.length !== new Set(body.ids).size || unique.some((id) => !RUN_ID_PATTERN.test(id))) {
    return errorJson(400, '无效的成绩选择');
  }

  try {
    let deleted = 0;
    for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
      const chunk = unique.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const result = await auth.db
        .prepare(`DELETE FROM run_records WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .run();
      deleted += Number(result.meta.changes ?? 0);
    }
    return json({ deleted });
  } catch (error) {
    return errorJson(500, (error as Error).message);
  }
};
