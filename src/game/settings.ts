import { applyDifficultyConfig } from './config';
import { cloudConfigured, cloudTables } from './cloud';
import { applyScoringSettings } from './scoring';
import { DATABASE_ID, SETTINGS_ROW_ID, SETTINGS_TABLE_ID, getActiveSettings, setActiveSettings, validateSettings, type GameSettings } from './settings-contract';

export interface SettingsRow { $id: string; payload: string; revision: number; score_epoch: number; updated_by: string; $updatedAt?: string }
let loading: Promise<GameSettings> | null = null;
/** Never cache across page reloads; players see saved parameters on next run. */
export async function loadGameSettings(force = false): Promise<GameSettings> {
  if (!force && loading) return loading;
  const read = (async () => {
    if (new URLSearchParams(location.search).get('noleaderboard') === '1') return getActiveSettings();
    if (!cloudConfigured()) return getActiveSettings();
    const row = await cloudTables().getRow({ databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, rowId: SETTINGS_ROW_ID });
    const settings = decodeSettingsRow(row as unknown as SettingsRow);
    setActiveSettings(settings); applyDifficultyConfig(settings.difficulties); applyScoringSettings(settings);
    return settings;
  })();
  loading = read;
  try { return await read; }
  finally { if (loading === read) loading = null; }
}
export function decodeSettingsRow(row: SettingsRow): GameSettings {
  const settings = validateSettings(JSON.parse(row.payload));
  if (settings.revision !== row.revision || settings.scoreEpoch !== row.score_epoch) throw new Error('配置版本不一致，请刷新重试');
  return settings;
}
export function settingsRowData(settings: GameSettings, userId: string): Record<string, unknown> {
  return { payload: JSON.stringify(validateSettings(settings)), revision: settings.revision, score_epoch: settings.scoreEpoch, updated_by: userId };
}
