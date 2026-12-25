import { DEFAULT_DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyConfig, type DifficultyId } from './config';
import { MUSIC_LAYERS, validateMedia, type MediaSettings } from './media-contract';
import {
  DIFFICULTY_FIELDS,
  ITEM_TYPES,
  SCORE_FIELDS,
  SETTINGS_SCHEMA_VERSION,
  validateSettings,
  type GameSettings,
  type ScoreRule,
} from './settings-contract';

export const CONFIG_EXPORT_FORMAT = 'echo-maze-admin-config' as const;
export const CONFIG_EXPORT_VERSION = 1 as const;
export const MAX_CONFIG_IMPORT_BYTES = 512 * 1024;

export type ConfigExportScope = 'all' | 'gameplay' | 'media';

export interface GameplayConfigPayload {
  difficulties: Record<DifficultyId, DifficultyConfig>;
  medalWeights: Record<DifficultyId, number>;
  scoreRules: Record<DifficultyId, ScoreRule>;
}

export interface SettingsExportBundle {
  format: typeof CONFIG_EXPORT_FORMAT;
  formatVersion: typeof CONFIG_EXPORT_VERSION;
  scope: ConfigExportScope;
  exportedAt: string;
  sourceMeta: {
    schemaVersion: number;
    revision: number;
    mediaRevision: number;
    scoreEpoch: number;
  };
  gameplay?: GameplayConfigPayload;
  media?: MediaSettings;
}

export interface ParsedConfigImport {
  scope: ConfigExportScope;
  gameplay: GameplayConfigPayload | null;
  media: MediaSettings | null;
  exportedAt: string | null;
  sourceMeta: { revision?: number; mediaRevision?: number } | null;
}

export interface ConfigImportDiff {
  gameplayChanged: boolean;
  mediaChanged: boolean;
  changedDifficulties: DifficultyId[];
  changedFieldCount: number;
  mediaChangedCount: number;
  lines: string[];
}

function extractGameplay(settings: GameSettings): GameplayConfigPayload {
  return {
    difficulties: structuredClone(settings.difficulties),
    medalWeights: { ...settings.medalWeights },
    scoreRules: structuredClone(settings.scoreRules),
  };
}

/** Build a validated, self-describing JSON bundle for export (never includes run records). */
export function buildSettingsExportBundle(
  settings: GameSettings,
  scope: ConfigExportScope,
  exportedAt = new Date(),
): SettingsExportBundle {
  const validated = validateSettings(settings);
  const bundle: SettingsExportBundle = {
    format: CONFIG_EXPORT_FORMAT,
    formatVersion: CONFIG_EXPORT_VERSION,
    scope,
    exportedAt: exportedAt.toISOString(),
    sourceMeta: {
      schemaVersion: validated.schemaVersion,
      revision: validated.revision,
      mediaRevision: validated.mediaRevision,
      scoreEpoch: validated.scoreEpoch,
    },
  };
  if (scope === 'all' || scope === 'gameplay') {
    bundle.gameplay = extractGameplay(validated);
  }
  if (scope === 'all' || scope === 'media') {
    bundle.media = structuredClone(validated.media);
  }
  return bundle;
}

export function serializeSettingsExport(settings: GameSettings, scope: ConfigExportScope, exportedAt = new Date()): string {
  return `${JSON.stringify(buildSettingsExportBundle(settings, scope, exportedAt), null, 2)}\n`;
}

export function makeExportFilename(settings: GameSettings, scope: ConfigExportScope, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const tag =
    scope === 'all'
      ? `all-R${settings.revision}-M${settings.mediaRevision}`
      : scope === 'gameplay'
        ? `gameplay-R${settings.revision}`
        : `media-M${settings.mediaRevision}`;
  return `echo-maze-config-${tag}-${stamp}.json`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parse and strictly validate an imported JSON config string.
 * Supports:
 * - Official `echo-maze-admin-config` export bundles (`all` / `gameplay` / `media`)
 * - Raw `GameSettings` payloads (e.g., direct `game_settings.payload` backups)
 * - Standalone `MediaSettings` objects when `targetScope === 'media'`
 *
 * Always strips/ignores external revision & scoreEpoch so optimistic locking stays bound to live DB state.
 */
export function parseSettingsImport(
  rawText: string,
  baseline: GameSettings,
  targetScope: ConfigExportScope = 'all',
): ParsedConfigImport {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('配置文件为空，请选择有效的 JSON 配置文件');
  }
  if (new TextEncoder().encode(rawText).byteLength > MAX_CONFIG_IMPORT_BYTES) {
    throw new Error('配置文件体积超过 512 KB 上限，请确认是否选择了正确的配置 JSON');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('JSON 解析失败，请检查文件语法是否完整');
  }
  if (!isPlainRecord(parsed)) {
    throw new Error('配置根结构必须是 JSON 对象');
  }

  // Explicitly guard against accidental/crafted run-record payloads.
  if ('rows' in parsed || 'run_records' in parsed || 'records' in parsed) {
    throw new Error('仅支持导入关卡与素材配置，不支持导入成绩记录');
  }

  let rawGameplay: unknown = null;
  let rawMedia: unknown = null;
  let exportedAt: string | null = null;
  let sourceMeta: { revision?: number; mediaRevision?: number } | null = null;

  if (parsed.format === CONFIG_EXPORT_FORMAT) {
    if (parsed.formatVersion !== CONFIG_EXPORT_VERSION) {
      throw new Error(`不支持的配置导出格式版本：${String(parsed.formatVersion)}`);
    }
    if (typeof parsed.exportedAt === 'string') exportedAt = parsed.exportedAt;
    if (isPlainRecord(parsed.sourceMeta)) {
      sourceMeta = {
        revision: typeof parsed.sourceMeta.revision === 'number' ? parsed.sourceMeta.revision : undefined,
        mediaRevision: typeof parsed.sourceMeta.mediaRevision === 'number' ? parsed.sourceMeta.mediaRevision : undefined,
      };
    }
    if (parsed.gameplay !== undefined) rawGameplay = parsed.gameplay;
    if (parsed.media !== undefined) rawMedia = parsed.media;
  } else if ('difficulties' in parsed || 'medalWeights' in parsed || 'scoreRules' in parsed) {
    // Raw GameSettings payload (or legacy settings snapshot)
    if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
      throw new Error(`不支持的配置架构版本：${String(parsed.schemaVersion)}`);
    }
    rawGameplay = {
      difficulties: parsed.difficulties,
      medalWeights: parsed.medalWeights,
      scoreRules: parsed.scoreRules,
    };
    if (parsed.media !== undefined) rawMedia = parsed.media;
    sourceMeta = {
      revision: typeof parsed.revision === 'number' ? parsed.revision : undefined,
      mediaRevision: typeof parsed.mediaRevision === 'number' ? parsed.mediaRevision : undefined,
    };
  } else if ('music' in parsed && 'medals' in parsed && 'echo' in parsed && 'death' in parsed) {
    // Raw MediaSettings JSON
    rawMedia = parsed;
  } else {
    throw new Error('未识别的配置文件格式，请选择管理后台导出的回声迷宫配置 JSON');
  }

  const wantGameplay = targetScope === 'all' || targetScope === 'gameplay';
  const wantMedia = targetScope === 'all' || targetScope === 'media';

  let validatedGameplay: GameplayConfigPayload | null = null;
  if (wantGameplay && rawGameplay !== null) {
    if (!isPlainRecord(rawGameplay)) {
      throw new Error('关卡参数（gameplay）结构无效');
    }
    const candidate = validateSettings({
      ...baseline,
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      difficulties: rawGameplay.difficulties,
      medalWeights: rawGameplay.medalWeights,
      scoreRules: rawGameplay.scoreRules,
    });
    validatedGameplay = extractGameplay(candidate);
  }

  let validatedMedia: MediaSettings | null = null;
  if (wantMedia && rawMedia !== null) {
    validatedMedia = validateMedia(rawMedia);
  }

  if (targetScope === 'gameplay' && !validatedGameplay) {
    throw new Error('该配置文件不包含关卡参数（gameplay），无法导入到「关卡参数」');
  }
  if (targetScope === 'media' && !validatedMedia) {
    throw new Error('该配置文件不包含音乐与勋章素材（media），无法导入到「音乐与勋章」');
  }
  if (!validatedGameplay && !validatedMedia) {
    throw new Error('配置文件中未包含可导入的关卡参数或素材配置');
  }

  const resolvedScope: ConfigExportScope =
    validatedGameplay && validatedMedia ? 'all' : validatedGameplay ? 'gameplay' : 'media';

  return {
    scope: resolvedScope,
    gameplay: validatedGameplay,
    media: validatedMedia,
    exportedAt,
    sourceMeta,
  };
}

/** Summarize exact field-level differences between current draft and an imported config. */
export function summarizeConfigImportDiff(
  currentGameplay: GameSettings,
  currentMedia: MediaSettings,
  imported: ParsedConfigImport,
): ConfigImportDiff {
  const changedDifficulties: DifficultyId[] = [];
  let changedFieldCount = 0;

  if (imported.gameplay) {
    for (const id of DIFFICULTY_ORDER) {
      let tierChanged = 0;
      const curDiff = currentGameplay.difficulties[id];
      const nextDiff = imported.gameplay.difficulties[id];
      for (const field of DIFFICULTY_FIELDS) {
        if (curDiff[field.key] !== nextDiff[field.key]) tierChanged += 1;
      }
      for (const kind of ITEM_TYPES) {
        if (curDiff.itemWeights[kind] !== nextDiff.itemWeights[kind]) tierChanged += 1;
      }
      if (currentGameplay.medalWeights[id] !== imported.gameplay.medalWeights[id]) tierChanged += 1;
      for (const field of SCORE_FIELDS) {
        if (currentGameplay.scoreRules[id][field.key] !== imported.gameplay.scoreRules[id][field.key]) tierChanged += 1;
      }
      if (tierChanged > 0) {
        changedDifficulties.push(id);
        changedFieldCount += tierChanged;
      }
    }
  }

  let mediaChangedCount = 0;
  if (imported.media) {
    for (const layer of MUSIC_LAYERS) {
      if (currentMedia.music[layer].url !== imported.media.music[layer].url) mediaChangedCount += 1;
      if (currentMedia.music[layer].volume !== imported.media.music[layer].volume) mediaChangedCount += 1;
    }
    if (currentMedia.echo.url !== imported.media.echo.url) mediaChangedCount += 1;
    if (currentMedia.echo.volume !== imported.media.echo.volume) mediaChangedCount += 1;
    if (currentMedia.death.url !== imported.media.death.url) mediaChangedCount += 1;
    if (currentMedia.death.volume !== imported.media.death.volume) mediaChangedCount += 1;
    for (const id of DIFFICULTY_ORDER) {
      if (currentMedia.medals[id] !== imported.media.medals[id]) mediaChangedCount += 1;
    }
  }

  const lines: string[] = [];
  if (imported.gameplay) {
    if (changedFieldCount > 0) {
      const names = changedDifficulties.map((id) => DEFAULT_DIFFICULTIES[id].label).join('、');
      lines.push(`• 关卡参数：共 ${changedFieldCount} 项变更（涉及：${names}）`);
    } else {
      lines.push('• 关卡参数：与当前草稿一致（0 项变更）');
    }
  }
  if (imported.media) {
    if (mediaChangedCount > 0) {
      lines.push(`• 音乐与勋章：共 ${mediaChangedCount} 项变更`);
    } else {
      lines.push('• 音乐与勋章：与当前草稿一致（0 项变更）');
    }
  }

  return {
    gameplayChanged: changedFieldCount > 0,
    mediaChanged: mediaChangedCount > 0,
    changedDifficulties,
    changedFieldCount,
    mediaChangedCount,
    lines,
  };
}
