import type { Env } from '../../../../server/env';
import { requireAdmin } from '../../../../server/auth';
import { assertSameOrigin, errorJson, json, readJsonBody } from '../../../../server/http';
import { ensureActiveSettings, updateActiveSettings } from '../../../../server/settings';
import { validateSettings } from '../../../../src/game/settings-contract';

interface ClearRecordsBody {
  expectedRevision?: number;
  expectedEpoch?: number;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody<ClearRecordsBody>(request);
  if (!body || !Number.isSafeInteger(body.expectedRevision) || !Number.isSafeInteger(body.expectedEpoch)) {
    return errorJson(400, '无效的清空请求');
  }

  try {
    const { row, settings: latest } = await ensureActiveSettings(auth.db);
    if (latest.revision !== body.expectedRevision || latest.scoreEpoch !== body.expectedEpoch) {
      return errorJson(409, '配置已更新，请重新读取后再清空');
    }

    const updated = validateSettings({
      ...latest,
      scoreEpoch: latest.scoreEpoch + 1,
    });

    // Advance score epoch first so in-flight old-epoch completions can never enter the new leaderboard.
    const bumped = await updateActiveSettings(auth.db, row, updated, auth.user.id);
    if (!bumped) {
      return errorJson(409, '配置已更新，请重新读取后再清空');
    }

    const deletedResult = await auth.db
      .prepare('DELETE FROM run_records WHERE score_epoch < ?')
      .bind(updated.scoreEpoch)
      .run();

    return json({
      settings: updated,
      deleted: Number(deletedResult.meta.changes ?? 0),
    });
  } catch (error) {
    return errorJson(500, (error as Error).message);
  }
};
