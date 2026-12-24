import type { Env } from '../../../server/env';
import { requireAdmin } from '../../../server/auth';
import { assertSameOrigin, errorJson, json, readJsonBody } from '../../../server/http';
import { ensureActiveSettings, updateActiveSettings } from '../../../server/settings';
import { validateMedia, type MediaSettings } from '../../../src/game/media-contract';
import { validateSettings } from '../../../src/game/settings-contract';

interface SaveMediaBody {
  media?: MediaSettings;
  expectedMediaRevision?: number;
}

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody<SaveMediaBody>(request);
  if (!body?.media || !Number.isSafeInteger(body.expectedMediaRevision)) {
    return errorJson(400, '无效的素材保存请求');
  }

  try {
    const validatedMedia = validateMedia(body.media);
    const { row, settings: latest } = await ensureActiveSettings(auth.db);
    if (latest.mediaRevision !== body.expectedMediaRevision) {
      return errorJson(409, '素材已在其他窗口更新，请重新读取后修改');
    }

    const updated = validateSettings({
      ...latest,
      media: validatedMedia,
      mediaRevision: latest.mediaRevision + 1,
    });

    const saved = await updateActiveSettings(auth.db, row, updated, auth.user.id);
    if (!saved) {
      return errorJson(409, '素材已在其他窗口更新，请重新读取后修改');
    }
    return json({ settings: updated });
  } catch (error) {
    return errorJson(400, (error as Error).message);
  }
};
