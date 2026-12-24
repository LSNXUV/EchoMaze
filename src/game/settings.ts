import { applyDifficultyConfig } from './config';
import { apiFetch, cloudConfigured } from './cloud';
import { applyScoringSettings } from './scoring';
import { getActiveSettings, setActiveSettings, validateSettings, type GameSettings } from './settings-contract';

export interface SettingsRow {
  $id: string;
  payload: string;
  revision: number;
  score_epoch: number;
  media_revision?: number;
  updated_by: string;
  $updatedAt?: string;
}

let loading: Promise<GameSettings> | null = null;

/** Never cache across page reloads; players see saved parameters on next run. */
export async function loadGameSettings(force = false): Promise<GameSettings> {
  if (!force && loading) return loading;
  const read = (async () => {
    if (new URLSearchParams(location.search).get('noleaderboard') === '1') return getActiveSettings();
    if (!cloudConfigured()) return getActiveSettings();
    const row = await apiFetch<SettingsRow>('/api/settings');
    const settings = decodeSettingsRow(row);
    setActiveSettings(settings);
    applyDifficultyConfig(settings.difficulties);
    applyScoringSettings(settings);
    return settings;
  })();
  loading = read;
  try {
    return await read;
  } finally {
    if (loading === read) loading = null;
  }
}

export function decodeSettingsRow(row: SettingsRow): GameSettings {
  const settings = validateSettings(JSON.parse(row.payload));
  if (settings.revision !== row.revision || settings.scoreEpoch !== row.score_epoch) {
    throw new Error('配置版本不一致，请刷新重试');
  }
  return settings;
}
