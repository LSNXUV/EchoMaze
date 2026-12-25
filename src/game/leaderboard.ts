import { apiFetch, cloudConfigured, readAccount } from './cloud';
import { buildCompetitionSnapshot, type CompetitionSnapshot, type RunRecordRow } from './competition';
import { scoreRun, CHALLENGE_VERSION, type RunResult } from './scoring';
import { getActiveSettings } from './settings-contract';
import { loadGameSettings } from './settings';

export type { CompetitionSnapshot, MedalRanking, RunRanking, TotalScoreRanking, RunRecordRow } from './competition';
export { buildCompetitionSnapshot } from './competition';
export interface PlayerIdentity { id: string; name: string }

interface RunsPageResponse {
  rows: RunRecordRow[];
  nextCursor: string | null;
}

/** Current-only append-only records. No legacy reads or record updates. */
export class Leaderboard {
  private identity: PlayerIdentity | null = null;
  private initPromise: Promise<boolean> | null = null;
  private readonly enabled = new URLSearchParams(location.search).get('noleaderboard') !== '1';
  private readonly pending = new Map<string, Promise<boolean>>();

  get ready(): boolean {
    return this.identity !== null;
  }
  get playerId(): string | null {
    return this.identity?.id ?? null;
  }
  get playerName(): string {
    return this.identity?.name ?? '访客';
  }

  resetIdentity(): void {
    this.identity = null;
    this.initPromise = null;
  }

  async init(): Promise<boolean> {
    if (!this.enabled || !cloudConfigured()) return false;
    if (this.initPromise) return this.initPromise;
    const read = (async () => {
      try {
        const user = await readAccount();
        this.identity = { id: user.id, name: user.name || user.email.split('@')[0] || '匿名玩家' };
        return true;
      } catch {
        this.identity = null;
        return false;
      }
    })();
    this.initPromise = read;
    const ok = await read;
    if (!ok && this.initPromise === read) this.initPromise = null;
    return ok;
  }

  /** Append-only submission; server recomputes score and enforces idempotency and ACLs. */
  async recordRun(result: RunResult): Promise<boolean> {
    if (!this.ready || !this.identity || !result) return false;
    if (this.pending.has(result.runId)) return this.pending.get(result.runId)!;
    const completed = { ...result, breakdown: { ...result.breakdown } };
    const write = (async () => {
      try {
        const settings = await loadGameSettings(true);
        if (
          completed.rulesVersion !== CHALLENGE_VERSION ||
          completed.configRevision !== settings.revision ||
          completed.scoreEpoch !== settings.scoreEpoch
        ) {
          return false;
        }
        const verified = scoreRun(completed, settings);
        if (
          verified.score !== completed.score ||
          verified.timeMs !== completed.timeMs ||
          Object.entries(verified.breakdown).some(
            ([key, value]) => completed.breakdown[key as keyof RunResult['breakdown']] !== value,
          )
        ) {
          return false;
        }
        await apiFetch<{ ok: boolean }>('/api/runs', {
          method: 'POST',
          body: JSON.stringify(completed),
        });
        return true;
      } catch {
        return false;
      }
    })();
    this.pending.set(result.runId, write);
    try {
      return await write;
    } finally {
      if (this.pending.get(result.runId) === write) this.pending.delete(result.runId);
    }
  }

  async competition(): Promise<CompetitionSnapshot | null> {
    if (!this.ready || !this.identity) return null;
    try {
      const settings = getActiveSettings();
      const rows: RunRecordRow[] = [];
      let cursor: string | null = null;
      for (;;) {
        const params = new URLSearchParams({ limit: '500' });
        if (cursor) params.set('cursor', cursor);
        const page = await apiFetch<RunsPageResponse>(`/api/runs?${params.toString()}`);
        rows.push(...page.rows);
        if (!page.nextCursor) break;
        if (page.nextCursor === cursor) throw new Error('Invalid pagination cursor');
        cursor = page.nextCursor;
      }
      return buildCompetitionSnapshot(rows, this.identity, settings);
    } catch {
      return null;
    }
  }
}
