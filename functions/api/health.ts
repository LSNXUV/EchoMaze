import { isAuthConfigured, type Env } from '../../server/env';
import { errorJson, json } from '../../server/http';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  if (!env.DB) {
    return errorJson(503, '云端数据库尚未绑定', { ok: false, configured: false });
  }
  try {
    await env.DB.prepare('SELECT 1').first();
    return json({
      ok: true,
      configured: true,
      backend: 'cloudflare-d1',
      authConfigured: isAuthConfigured(env),
    });
  } catch (error) {
    return errorJson(503, `数据库连接失败：${(error as Error).message}`, { ok: false, configured: false });
  }
};
