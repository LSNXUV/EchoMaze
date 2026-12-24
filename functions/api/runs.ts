import type { Env } from '../../server/env';
import { requireUser } from '../../server/auth';
import { assertSameOrigin, errorJson, json, readJsonBody } from '../../server/http';
import { ensureActiveSettings } from '../../server/settings';
import { RUN_ID_PATTERN, toRunRecordRow, type DbRunRow } from '../../server/runs';
import { CHALLENGE_VERSION, scoreRun, type RunResult } from '../../src/game/scoring';

const MAX_PAGE_LIMIT = 500;

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;

  try {
    const { settings } = await ensureActiveSettings(auth.db);
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor')?.trim() || '';
    const requestedLimit = Number(url.searchParams.get('limit') || MAX_PAGE_LIMIT);
    const limit = Number.isInteger(requestedLimit) && requestedLimit >= 1
      ? Math.min(requestedLimit, MAX_PAGE_LIMIT)
      : MAX_PAGE_LIMIT;

    const sql = cursor
      ? `SELECT id, user_id, user_name, difficulty, time_ms, echo_count, pickup_count, spawned_items,
                seed, rules_version, score, config_revision, score_epoch, created_at
         FROM run_records
         WHERE rules_version = ? AND config_revision = ? AND score_epoch = ? AND id > ?
         ORDER BY id ASC
         LIMIT ?`
      : `SELECT id, user_id, user_name, difficulty, time_ms, echo_count, pickup_count, spawned_items,
                seed, rules_version, score, config_revision, score_epoch, created_at
         FROM run_records
         WHERE rules_version = ? AND config_revision = ? AND score_epoch = ?
         ORDER BY id ASC
         LIMIT ?`;

    const params = cursor
      ? [CHALLENGE_VERSION, settings.revision, settings.scoreEpoch, cursor, limit + 1]
      : [CHALLENGE_VERSION, settings.revision, settings.scoreEpoch, limit + 1];

    const { results } = await auth.db.prepare(sql).bind(...params).all<DbRunRow>();
    const hasMore = results.length > limit;
    const pageRows = hasMore ? results.slice(0, limit) : results;
    const nextCursor = hasMore ? pageRows[pageRows.length - 1]?.id ?? null : null;

    return json({
      rows: pageRows.map(toRunRecordRow),
      nextCursor,
    });
  } catch (error) {
    return errorJson(500, (error as Error).message);
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const originError = assertSameOrigin(request);
  if (originError) return originError;

  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;

  const body = await readJsonBody<RunResult>(request);
  if (!body || typeof body !== 'object' || !RUN_ID_PATTERN.test(String(body.runId ?? ''))) {
    return errorJson(400, '无效的成绩数据');
  }

  try {
    const { settings } = await ensureActiveSettings(auth.db);
    if (
      body.rulesVersion !== CHALLENGE_VERSION ||
      body.configRevision !== settings.revision ||
      body.scoreEpoch !== settings.scoreEpoch
    ) {
      return errorJson(409, '参数版本或成绩批次已变更，本局成绩不再计入当前榜单');
    }

    const verified = scoreRun(
      {
        runId: body.runId,
        difficulty: body.difficulty,
        timeMs: body.timeMs,
        echoes: body.echoes,
        pickups: body.pickups,
        spawnedItems: body.spawnedItems,
        seed: body.seed,
      },
      settings,
    );

    if (
      verified.score !== body.score ||
      verified.timeMs !== body.timeMs ||
      !body.breakdown ||
      verified.breakdown.base !== body.breakdown.base ||
      verified.breakdown.timeBonus !== body.breakdown.timeBonus ||
      verified.breakdown.pickupBonus !== body.breakdown.pickupBonus ||
      verified.breakdown.echoPenalty !== body.breakdown.echoPenalty
    ) {
      return errorJson(400, '计分校验未通过');
    }

    const userName = (auth.user.name || auth.user.email.split('@')[0] || '匿名玩家').slice(0, 64);
    const createdAt = new Date().toISOString();

    const inserted = await auth.db
      .prepare(
        `INSERT OR IGNORE INTO run_records (
           id, user_id, user_name, difficulty, time_ms, echo_count, pickup_count, spawned_items,
           seed, rules_version, score, config_revision, score_epoch, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        verified.runId,
        auth.user.id,
        userName,
        verified.difficulty,
        verified.timeMs,
        verified.echoes,
        verified.pickups,
        verified.spawnedItems,
        verified.seed,
        verified.rulesVersion,
        verified.score,
        verified.configRevision,
        verified.scoreEpoch,
        createdAt,
      )
      .run();

    if (Number(inserted.meta.changes ?? 0) === 1) {
      return json({ ok: true, id: verified.runId }, 201);
    }

    // Idempotency check: duplicate runId succeeds only when every submitted fact matches.
    const existing = await auth.db
      .prepare(
        `SELECT id, user_id, user_name, difficulty, time_ms, echo_count, pickup_count, spawned_items,
                seed, rules_version, score, config_revision, score_epoch, created_at
         FROM run_records
         WHERE id = ?
         LIMIT 1`,
      )
      .bind(verified.runId)
      .first<DbRunRow>();

    if (
      existing &&
      existing.user_id === auth.user.id &&
      existing.difficulty === verified.difficulty &&
      Number(existing.time_ms) === verified.timeMs &&
      Number(existing.echo_count) === verified.echoes &&
      Number(existing.pickup_count) === verified.pickups &&
      Number(existing.spawned_items) === verified.spawnedItems &&
      Number(existing.seed) === verified.seed &&
      Number(existing.rules_version) === verified.rulesVersion &&
      Number(existing.score) === verified.score &&
      Number(existing.config_revision) === verified.configRevision &&
      Number(existing.score_epoch) === verified.scoreEpoch
    ) {
      return json({ ok: true, id: verified.runId, idempotent: true }, 200);
    }

    return errorJson(409, '成绩 ID 冲突');
  } catch (error) {
    return errorJson(400, (error as Error).message);
  }
};
