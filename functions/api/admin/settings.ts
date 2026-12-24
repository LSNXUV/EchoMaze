import type { Env } from '../../../server/env';
import { requireAdmin } from '../../../server/auth';
import { assertSameOrigin, errorJson, json, readJsonBody } from '../../../server/http';
import { ensureActiveSettings, updateActiveSettings } from '../../../server/settings';
import { validateSettings, type GameSettings } from '../../../src/game/settings-contract';

interface SaveSettingsBody {
  draft?: GameSettings;
  expectedRevision?: number;
  expectedScoreEpoch?: number;
}

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody<SaveSettingsBody>(request);
  if (!body?.draft || !Number.isSafeInteger(body.expectedRevision)) {
    return errorJson(400, '无效的参数保存请求');
  }

  try {
    const { row, settings: latest } = await ensureActiveSettings(auth.db);
    const expectedEpoch = body.expectedScoreEpoch ?? body.draft.scoreEpoch;
    if (latest.revision !== body.expectedRevision || latest.scoreEpoch !== expectedEpoch) {
      return errorJson(409, '配置已在其他窗口更新，请重新读取后修改');
    }

    const updated = validateSettings({
      ...body.draft,
      revision: latest.revision + 1,
      scoreEpoch: latest.scoreEpoch,
      media: latest.media,
      mediaRevision: latest.mediaRevision,
    });

    const saved = await updateActiveSettings(auth.db, row, updated, auth.user.id);
    if (!saved) {
      return errorJson(409, '配置已在其他窗口更新，请重新读取后修改');
    }
    return json({ settings: updated });
  } catch (error) {
    return errorJson(400, (error as Error).message);
  }
};
