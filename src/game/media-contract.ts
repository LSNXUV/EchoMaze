import { DIFFICULTY_ORDER, type DifficultyId } from './config';

export const MUSIC_LAYERS = ['ambient', 'tension', 'drone'] as const;
export type MusicLayer = typeof MUSIC_LAYERS[number];
export const MUSIC_LABELS: Record<MusicLayer, string> = { ambient: '背景环境', tension: '追逐紧张层', drone: '低音氛围层' };
export interface AudioResource { url: string; volume: number }
export interface MediaSettings {
  music: Record<MusicLayer, AudioResource>;
  echo: AudioResource;
  death: AudioResource;
  medals: Record<DifficultyId, string>;
}

/** Local, deployment-owned defaults; no authentication or external host needed. */
export const DEFAULT_MEDIA: MediaSettings = {
  music: {
    ambient: { url: '/audio/bed-cavern.ogg', volume: 1 },
    tension: { url: '/audio/bed-tension.ogg', volume: 1 },
    drone: { url: '/audio/bed-dark.ogg', volume: 1 },
  },
  echo: { url: '/audio/scanner.mp3', volume: 1 },
  death: { url: '/audio/dead.mp3', volume: 1 },
  medals: { tutorial: '/images/medals/1.png', easy: '/images/medals/2.png',
    normal: '/images/medals/3.png', hard: '/images/medals/4.png' },
};
export const freshMediaDefaults = (): MediaSettings => structuredClone(DEFAULT_MEDIA);

/** Resource links are never HTML or executable protocols; query strings allowed. */
export function validateResourceUrl(value: unknown, label = '资源链接'): string {
  if (typeof value !== 'string') throw new Error(`${label}必须填写链接`);
  const text = value.trim();
  if (!text || text.length > 2048 || /[\u0000-\u0020\u007f<>"'\\]/.test(text)) {
    throw new Error(`${label}不能为空、包含空格/控制字符或超过2048字符`);
  }
  if (text.startsWith('/') && !text.startsWith('//')) {
    const url = new URL(text, 'https://resource.invalid');
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname); } catch { throw new Error(`${label}包含无效的转义字符`); }
    if (url.origin !== 'https://resource.invalid' || /^\/(?:v[12]|api)(?:\/|$)/.test(pathname)) {
      throw new Error(`${label}必须是本站素材路径，不能是数据接口`);
    }
    return text;
  }
  let url: URL;
  try { url = new URL(text); } catch { throw new Error(`${label}必须是HTTPS链接或本站 / 开头的路径`); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new Error(`${label}只支持HTTPS链接或本站路径，不允许嵌入账号密码`);
  }
  return url.href;
}
export function validateMedia(value: unknown): MediaSettings {
  if (!value || typeof value !== 'object') throw new Error('素材配置无效');
  const raw = value as MediaSettings, result = freshMediaDefaults();
  const audio = (candidate: AudioResource | undefined, label: string): AudioResource => {
    if (!candidate || typeof candidate.volume !== 'number' || !Number.isFinite(candidate.volume) ||
        candidate.volume < 0 || candidate.volume > 1) throw new Error(`${label}音量必须在0–100%之间`);
    return { url: validateResourceUrl(candidate.url, label), volume: candidate.volume };
  };
  for (const layer of MUSIC_LAYERS) result.music[layer] = audio(raw.music?.[layer], MUSIC_LABELS[layer]);
  result.echo = audio(raw.echo, '回声扫描'); result.death = audio(raw.death, '死亡突脸');
  for (const id of DIFFICULTY_ORDER) result.medals[id] = validateResourceUrl(raw.medals?.[id], `${id}勋章`);
  return result;
}
export function mediaFingerprint(value: MediaSettings): string { return JSON.stringify(validateMedia(value)); }
