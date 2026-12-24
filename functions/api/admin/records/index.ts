import type { Env } from '../../../../server/env';
import { requireAdmin } from '../../../../server/auth';
import { errorJson, json } from '../../../../server/http';
import { ensureActiveSettings } from '../../../../server/settings';
import { decodeAdminCursor, encodeAdminCursor, toRunRecordRow, type DbRunRow } from '../../../../server/runs';
import { DIFFICULTY_ORDER, type DifficultyId } from '../../../../src/game/config';
import { CHALLENGE_VERSION } from '../../../../src/game/settings-contract';

const PAGE_SIZE = 25;

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = await requireAdmin(request, env);
  if (auth instanceof Response) return auth;

  const url = new URL(request.url);
  const difficulty = url.searchParams.get('difficulty') || 'all';
  const version = url.searchParams.get('version') || 'all';
  const rawCursor = url.searchParams.get('cursor');

  if (difficulty !== 'all' && !DIFFICULTY_ORDER.includes(difficulty as DifficultyId)) {
    return errorJson(400, '无效的难度筛选');
  }
  if (!['all', 'current', 'outdated'].includes(version)) {
    return errorJson(400, '无效的参数筛选');
  }
  const cursor = rawCursor ? decodeAdminCursor(rawCursor) : null;
  if (rawCursor && !cursor) {
    return errorJson(400, '无效的分页游标');
  }

  try {
    const { settings } = await ensureActiveSettings(auth.db);

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (difficulty !== 'all') {
      clauses.push('difficulty = ?');
      params.push(difficulty);
    }
    if (version === 'current') {
      clauses.push('rules_version = ? AND config_revision = ? AND score_epoch = ?');
      params.push(CHALLENGE_VERSION, settings.revision, settings.scoreEpoch);
    } else if (version === 'outdated') {
      clauses.push('(rules_version != ? OR config_revision != ? OR score_epoch != ?)');
      params.push(CHALLENGE_VERSION, settings.revision, settings.scoreEpoch);
    }

    const baseWhere = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = await auth.db
      .prepare(`SELECT COUNT(*) AS total FROM run_records ${baseWhere}`)
      .bind(...params)
      .first<{ total: number }>();
    const total = Number(countRow?.total ?? 0);

    const pageClauses = [...clauses];
    const pageParams = [...params];
    if (cursor) {
      pageClauses.push('(created_at < ? OR (created_at = ? AND id < ?))');
      pageParams.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const pageWhere = pageClauses.length ? `WHERE ${pageClauses.join(' AND ')}` : '';

    const { results } = await auth.db
      .prepare(
        `SELECT id, user_id, user_name, difficulty, time_ms, echo_count, pickup_count, spawned_items,
                seed, rules_version, score, config_revision, score_epoch, created_at
         FROM run_records
         ${pageWhere}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(...pageParams, PAGE_SIZE + 1)
      .all<DbRunRow>();

    const hasMore = results.length > PAGE_SIZE;
    const rows = hasMore ? results.slice(0, PAGE_SIZE) : results;
    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last ? encodeAdminCursor(last.created_at, last.id) : null;

    return json({
      rows: rows.map(toRunRecordRow),
      total,
      nextCursor,
    });
  } catch (error) {
    return errorJson(500, (error as Error).message);
  }
};
