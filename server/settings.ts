import { DEFAULT_SETTINGS, SETTINGS_ROW_ID, validateSettings, type GameSettings } from '../src/game/settings-contract';

export interface StoredSettingsRow {
  id: string;
  payload: string;
  revision: number;
  score_epoch: number;
  media_revision: number;
  updated_by: string;
  updated_at: string;
}

export async function ensureActiveSettings(db: D1Database): Promise<{ row: StoredSettingsRow; settings: GameSettings }> {
  const select = () =>
    db
      .prepare(
        `SELECT id, payload, revision, score_epoch, media_revision, updated_by, updated_at
         FROM game_settings
         WHERE id = ?
         LIMIT 1`,
      )
      .bind(SETTINGS_ROW_ID)
      .first<StoredSettingsRow>();

  let row = await select();
  if (!row) {
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT OR IGNORE INTO game_settings (id, payload, revision, score_epoch, media_revision, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        SETTINGS_ROW_ID,
        JSON.stringify(DEFAULT_SETTINGS),
        DEFAULT_SETTINGS.revision,
        DEFAULT_SETTINGS.scoreEpoch,
        DEFAULT_SETTINGS.mediaRevision,
        'setup',
        now,
      )
      .run();
    row = await select();
  }
  if (!row) throw new Error('无法初始化游戏配置');

  const settings = validateSettings(JSON.parse(row.payload));
  if (settings.revision !== Number(row.revision) || settings.scoreEpoch !== Number(row.score_epoch)) {
    throw new Error('配置版本不一致，请刷新重试');
  }
  return { row, settings };
}

/** Conditional optimistic-lock update so strict concurrent edits cannot overwrite each other. */
export async function updateActiveSettings(
  db: D1Database,
  current: StoredSettingsRow,
  nextSettings: GameSettings,
  updatedBy: string,
): Promise<boolean> {
  const validated = validateSettings(nextSettings);
  const result = await db
    .prepare(
      `UPDATE game_settings
       SET payload = ?, revision = ?, score_epoch = ?, media_revision = ?, updated_by = ?, updated_at = ?
       WHERE id = ? AND revision = ? AND score_epoch = ? AND media_revision = ?`,
    )
    .bind(
      JSON.stringify(validated),
      validated.revision,
      validated.scoreEpoch,
      validated.mediaRevision,
      updatedBy,
      new Date().toISOString(),
      SETTINGS_ROW_ID,
      Number(current.revision),
      Number(current.score_epoch),
      Number(current.media_revision),
    )
    .run();
  return Number(result.meta.changes ?? 0) === 1;
}
