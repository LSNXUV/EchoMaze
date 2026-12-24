import { apiFetch, isAdministrator, readAccount, type CloudUser } from './game/cloud';
import { validateSettings, type GameSettings } from './game/settings-contract';
import { DIFFICULTY_ORDER } from './game/config';
import { decodeSettingsRow, type SettingsRow } from './game/settings';
import type { RunRecordRow } from './game/competition';
import { validateMedia, type MediaSettings } from './game/media-contract';

export type AdminUser = CloudUser;
export interface RecordFilter {
  difficulty: string;
  version: 'all' | 'current' | 'outdated';
}
export interface RecordPage {
  rows: RunRecordRow[];
  total: number;
  nextCursor: string | null;
}

/** Server-side checks in Cloudflare Pages Functions are authoritative; local checks are for UX. */
export class AdminService {
  constructor(private backend = { account: readAccount, fetch: apiFetch }) {}
  private user: AdminUser | null = null;

  async authenticate(): Promise<AdminUser> {
    this.user = await this.backend.account();
    return this.user;
  }

  get authorized(): boolean {
    return isAdministrator(this.user);
  }

  private requireAdmin(): AdminUser {
    if (!this.user || !this.authorized) throw new Error('没有管理员权限');
    return this.user;
  }

  async readSettings(): Promise<GameSettings> {
    this.requireAdmin();
    const row = await this.backend.fetch<SettingsRow>('/api/settings');
    return decodeSettingsRow(row);
  }

  async saveSettings(draft: GameSettings, expectedRevision: number): Promise<GameSettings> {
    await this.authenticate();
    this.requireAdmin();
    const validated = validateSettings(draft);
    const response = await this.backend.fetch<{ settings: GameSettings }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        draft: validated,
        expectedRevision,
        expectedScoreEpoch: validated.scoreEpoch,
      }),
    });
    return validateSettings(response.settings);
  }

  /** Media-only revision: preserves current scores, epoch, rules and world tuning. */
  async saveMedia(draft: MediaSettings, expectedMediaRevision: number): Promise<GameSettings> {
    const media = validateMedia(draft);
    await this.authenticate();
    this.requireAdmin();
    const response = await this.backend.fetch<{ settings: GameSettings }>('/api/admin/media', {
      method: 'PUT',
      body: JSON.stringify({ media, expectedMediaRevision }),
    });
    return validateSettings(response.settings);
  }

  async listRecords(filter: RecordFilter, _settings: GameSettings, cursor?: string): Promise<RecordPage> {
    this.requireAdmin();
    if (filter.difficulty !== 'all' && !DIFFICULTY_ORDER.includes(filter.difficulty as typeof DIFFICULTY_ORDER[number])) {
      throw new Error('无效的难度筛选');
    }
    if (!['all', 'current', 'outdated'].includes(filter.version)) {
      throw new Error('无效的参数筛选');
    }
    const params = new URLSearchParams({
      difficulty: filter.difficulty,
      version: filter.version,
    });
    if (cursor) params.set('cursor', cursor);
    return this.backend.fetch<RecordPage>(`/api/admin/records?${params.toString()}`);
  }

  async deleteRecords(ids: string[]): Promise<number> {
    await this.authenticate();
    this.requireAdmin();
    const unique = [...new Set(ids)];
    if (!unique.length || unique.length > 100 || unique.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(id))) {
      throw new Error('无效的成绩选择');
    }
    const response = await this.backend.fetch<{ deleted: number }>('/api/admin/records/delete', {
      method: 'POST',
      body: JSON.stringify({ ids: unique }),
    });
    return response.deleted;
  }

  /** New score epoch first invalidates in-flight old completions; server deletes old-epoch runs atomically. */
  async clearRecords(expectedRevision: number, expectedEpoch: number): Promise<{ settings: GameSettings; deleted: number }> {
    await this.authenticate();
    this.requireAdmin();
    const response = await this.backend.fetch<{ settings: GameSettings; deleted: number }>('/api/admin/records/clear', {
      method: 'POST',
      body: JSON.stringify({ expectedRevision, expectedEpoch }),
    });
    return { settings: validateSettings(response.settings), deleted: response.deleted };
  }
}
