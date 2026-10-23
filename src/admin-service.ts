import { Query, type Models } from 'appwrite';
import { cloudTables, isAdministrator, readAccount } from './game/cloud';
import { CHALLENGE_VERSION, DATABASE_ID, RUN_TABLE_ID, SETTINGS_ROW_ID, SETTINGS_TABLE_ID, validateSettings, type GameSettings } from './game/settings-contract';
import { DIFFICULTY_ORDER } from './game/config';
import { decodeSettingsRow, settingsRowData, type SettingsRow } from './game/settings';
import type { RunRecordRow } from './game/competition';
import { validateMedia, type MediaSettings } from './game/media-contract';

export type AdminUser = Models.User<Models.Preferences>;
export interface RecordFilter { difficulty: string; version: 'all' | 'current' | 'outdated' }
export interface RecordPage { rows: RunRecordRow[]; total: number }
/** ACLs on the cloud tables are the authority; local checks are for honest UX. */
export class AdminService {
  constructor(private backend = { tables: cloudTables, account: readAccount }) {}
  private user: AdminUser | null = null;
  async authenticate(): Promise<AdminUser> { this.user = await this.backend.account(); return this.user; }
  get authorized(): boolean { return isAdministrator(this.user); }
  private requireAdmin(): AdminUser {
    if (!this.user || !this.authorized) throw new Error('没有管理员权限');
    return this.user;
  }
  async readSettings(): Promise<GameSettings> {
    this.requireAdmin();
    const row = await this.backend.tables().getRow({ databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, rowId: SETTINGS_ROW_ID });
    return decodeSettingsRow(row as unknown as SettingsRow);
  }
  async saveSettings(draft: GameSettings, expectedRevision: number): Promise<GameSettings> {
    await this.authenticate();
    const user = this.requireAdmin();
    const latest = await this.readSettings();
    if (latest.revision !== expectedRevision || latest.scoreEpoch !== draft.scoreEpoch) throw new Error('配置已在其他窗口更新，请重新读取后修改');
    const updated = validateSettings({ ...draft, revision: latest.revision + 1, scoreEpoch: latest.scoreEpoch,
      media: latest.media, mediaRevision: latest.mediaRevision });
    await this.backend.tables().updateRow({ databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, rowId: SETTINGS_ROW_ID, data: settingsRowData(updated, user.$id) });
    return updated;
  }
  /** Media-only revision: preserves current scores, epoch, rules and world tuning. */
  async saveMedia(draft: MediaSettings, expectedMediaRevision: number): Promise<GameSettings> {
    const media = validateMedia(draft);
    await this.authenticate();
    const user = this.requireAdmin(), latest = await this.readSettings();
    if (latest.mediaRevision !== expectedMediaRevision) throw new Error('素材已在其他窗口更新，请重新读取后修改');
    const updated = validateSettings({ ...latest, media, mediaRevision: latest.mediaRevision + 1 });
    await this.backend.tables().updateRow({ databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, rowId: SETTINGS_ROW_ID,
      data: settingsRowData(updated, user.$id) });
    return updated;
  }
  async listRecords(filter: RecordFilter, settings: GameSettings, cursor?: string): Promise<RecordPage> {
    this.requireAdmin();
    if (filter.difficulty !== 'all' && !DIFFICULTY_ORDER.includes(filter.difficulty as typeof DIFFICULTY_ORDER[number])) throw new Error('无效的难度筛选');
    if (!['all', 'current', 'outdated'].includes(filter.version)) throw new Error('无效的参数筛选');
    const queries = [Query.orderDesc('created_at'), Query.orderDesc('$id'), Query.limit(25)];
    if (filter.difficulty !== 'all') queries.push(Query.equal('difficulty', filter.difficulty));
    const current = [Query.equal('rules_version', CHALLENGE_VERSION), Query.equal('config_revision', settings.revision), Query.equal('score_epoch', settings.scoreEpoch)];
    if (filter.version === 'current') queries.push(...current);
    if (filter.version === 'outdated') queries.push(Query.or([Query.notEqual('rules_version', CHALLENGE_VERSION), Query.notEqual('config_revision', settings.revision), Query.notEqual('score_epoch', settings.scoreEpoch)]));
    if (cursor) queries.push(Query.cursorAfter(cursor));
    const page = await this.backend.tables().listRows({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, queries });
    return { rows: page.rows as unknown as RunRecordRow[], total: page.total };
  }
  async deleteRecords(ids: string[]): Promise<number> {
    await this.authenticate();
    this.requireAdmin();
    const unique = [...new Set(ids)];
    if (!unique.length || unique.length > 100 || unique.some((id) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(id))) throw new Error('无效的成绩选择');
    return this.deleteBatch(unique);
  }
  /** Use the declared SDK deletion API, serially, with explicit rate-limit backoff. */
  private async deleteBatch(ids: string[]): Promise<number> {
    let deleted = 0;
    for (const rowId of ids) {
      for (let retry = 0; ; retry++) {
        try {
          await this.backend.tables().deleteRow({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, rowId });
          deleted++;
          break;
        } catch (error) {
          const code = Number((error as { code?: number }).code);
          if (code === 404) break; // Another administrator already deleted it.
          if (code === 429 && retry < 3) {
            await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** retry));
            continue;
          }
          throw new Error(`已删除 ${deleted} 条，剩余操作失败：${(error as Error).message}`);
        }
      }
      if (ids.length > 1) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return deleted;
  }
  /** New score epoch first invalidates in-flight old completions. Current-epoch
   * newly completed runs are intentionally preserved if they arrive mid-clear. */
  async clearRecords(expectedRevision: number, expectedEpoch: number): Promise<{ settings: GameSettings; deleted: number }> {
    await this.authenticate();
    const user = this.requireAdmin(), latest = await this.readSettings();
    if (latest.revision !== expectedRevision || latest.scoreEpoch !== expectedEpoch) throw new Error('配置已更新，请重新读取后再清空');
    const settings = validateSettings({ ...latest, scoreEpoch: latest.scoreEpoch + 1 });
    await this.backend.tables().updateRow({ databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, rowId: SETTINGS_ROW_ID, data: settingsRowData(settings, user.$id) });
    let deleted = 0;
    for (;;) {
      const filter = [Query.lessThan('score_epoch', settings.scoreEpoch), Query.orderAsc('$id'), Query.limit(100)];
      const remaining = await this.backend.tables().listRows({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, queries: filter });
      if (!remaining.rows.length) break;
      try { deleted += await this.deleteBatch(remaining.rows.map((row) => row.$id)); }
      catch (error) { throw new Error(`成绩批次 ${settings.scoreEpoch} 已开启；此前已删除 ${deleted} 条。${(error as Error).message}`); }
    }
    return { settings, deleted };
  }
}
