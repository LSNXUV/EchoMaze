import { Query, Permission, Role, type TablesDB } from 'appwrite';
import { cloudConfigured, cloudTables, readAccount } from './cloud';
import { buildCompetitionSnapshot, type CompetitionSnapshot, type RunRecordRow } from './competition';
import { scoreRun, CHALLENGE_VERSION, type RunResult } from './scoring';
import { DATABASE_ID, RUN_TABLE_ID, getActiveSettings } from './settings-contract';
import { loadGameSettings } from './settings';
export type { CompetitionSnapshot, MedalRanking, RunRanking, TotalScoreRanking, RunRecordRow } from './competition';
export { buildCompetitionSnapshot } from './competition';
export interface PlayerIdentity { id: string; name: string }

/** Current-only append-only records. No legacy reads or record updates. */
export class Leaderboard {
  private tables: TablesDB | null = null;
  private identity: PlayerIdentity | null = null;
  private initPromise: Promise<boolean> | null = null;
  private readonly enabled = new URLSearchParams(location.search).get('noleaderboard') !== '1';
  private readonly pending = new Map<string, Promise<boolean>>();
  get ready(): boolean { return this.tables !== null && this.identity !== null; }
  get playerId(): string | null { return this.identity?.id ?? null; }
  get playerName(): string { return this.identity?.name ?? '访客'; }
  async init(): Promise<boolean> {
    if (!this.enabled || !cloudConfigured()) return false;
    if (this.initPromise) return this.initPromise;
    const read = (async () => {
      try {
        const user = await readAccount();
        this.tables = cloudTables(); this.identity = { id: user.$id, name: user.name || user.email.split('@')[0] || '匿名玩家' };
        return true;
      } catch { return false; }
    })();
    this.initPromise = read;
    const ok = await read;
    if (!ok && this.initPromise === read) this.initPromise = null;
    return ok;
  }
  /** Rows have read-only ACLs; only the server-bound administrator may delete. */
  async recordRun(result: RunResult): Promise<boolean> {
    if (!this.ready || !this.tables || !this.identity || !result) return false;
    if (this.pending.has(result.runId)) return this.pending.get(result.runId)!;
    const completed = { ...result, breakdown: { ...result.breakdown } };
    const identity = { ...this.identity };
    const write = (async () => {
      try {
        const settings = await loadGameSettings(true);
        if (completed.rulesVersion !== CHALLENGE_VERSION || completed.configRevision !== settings.revision || completed.scoreEpoch !== settings.scoreEpoch) return false;
        const verified = scoreRun(completed, settings);
        if (verified.score !== completed.score || verified.timeMs !== completed.timeMs ||
            Object.entries(verified.breakdown).some(([key, value]) => completed.breakdown[key as keyof RunResult['breakdown']] !== value)) return false;
        const data = { user_id: identity.id, user_name: identity.name.slice(0, 64), difficulty: completed.difficulty,
          time_ms: completed.timeMs, echo_count: completed.echoes, pickup_count: completed.pickups, spawned_items: completed.spawnedItems,
          seed: completed.seed, rules_version: completed.rulesVersion, score: completed.score,
          config_revision: completed.configRevision, score_epoch: completed.scoreEpoch, created_at: new Date().toISOString() };
        try {
          await this.tables!.createRow({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, rowId: completed.runId, data,
            permissions: [Permission.read(Role.users())] });
        } catch (error) {
          if ((error as { code?: number }).code !== 409) throw error;
          // Idempotency: an existing ID is success only when every submitted fact matches.
          const existing = await this.tables!.getRow({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, rowId: completed.runId });
          if (Object.entries(data).filter(([key]) => key !== 'created_at').some(([key, value]) => existing[key] !== value)) return false;
        }
        return true;
      } catch { return false; }
    })();
    this.pending.set(result.runId, write);
    try { return await write; }
    finally { if (this.pending.get(result.runId) === write) this.pending.delete(result.runId); }
  }
  async competition(): Promise<CompetitionSnapshot | null> {
    if (!this.ready || !this.tables || !this.identity) return null;
    try {
      const settings = getActiveSettings(), rows: RunRecordRow[] = [];
      let cursor: string | undefined;
      for (;;) {
        const queries = [Query.equal('rules_version', CHALLENGE_VERSION), Query.equal('config_revision', settings.revision),
          Query.equal('score_epoch', settings.scoreEpoch), Query.orderAsc('$id'), Query.limit(100)];
        if (cursor) queries.push(Query.cursorAfter(cursor));
        const page = await this.tables.listRows({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, queries });
        rows.push(...page.rows as unknown as RunRecordRow[]);
        if (page.rows.length < 100) break;
        const next = page.rows.at(-1)?.$id;
        if (!next || next === cursor) throw new Error('Invalid pagination cursor');
        cursor = next;
      }
      return buildCompetitionSnapshot(rows, this.identity, settings);
    } catch { return null; }
  }
}
