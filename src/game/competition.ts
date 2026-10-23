import { DIFFICULTY_ORDER, type DifficultyId } from './config';
import { CHALLENGE_VERSION, scoreRun } from './scoring';
import { getActiveSettings, type GameSettings } from './settings-contract';
import type { PlayerIdentity } from './leaderboard';

export interface RunRecordRow {
  $id: string; user_id: string; user_name: string; difficulty: string;
  time_ms: number; echo_count: number; pickup_count: number; spawned_items: number;
  seed: number; rules_version: number; score: number; created_at: string;
  config_revision: number; score_epoch: number;
}
export interface MedalRanking {
  userId: string; name: string; rank: number; weight: number; badges: number; medals: DifficultyId[];
}
export interface RunRanking {
  userId: string; name: string; rank: number; difficulty: DifficultyId; timeMs: number;
  score: number; echoes: number; pickups: number; runId: string;
}
export interface TotalScoreRanking {
  userId: string; name: string; rank: number; totalScore: number;
  scores: Record<DifficultyId, number>;
}
export interface CompetitionSnapshot {
  playerId: string; playerName: string; configRevision: number; scoreEpoch: number;
  medalRanks: MedalRanking[];
  totalScoreRanks: TotalScoreRanking[];
  timeRanks: Record<DifficultyId, RunRanking[]>;
  scoreRanks: Record<DifficultyId, RunRanking[]>;
  personal: {
    weight: number; badges: number; medalRank: number | null;
    totalScore: number; totalScoreRank: number | null;
    levels: Record<DifficultyId, { bestTimeMs: number | null; timeRank: number | null; bestScore: number | null; scoreRank: number | null }>;
  };
}
const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
function recordOf<T>(create: () => T): Record<DifficultyId, T> {
  return Object.fromEntries(DIFFICULTY_ORDER.map((id) => [id, create()])) as Record<DifficultyId, T>;
}
export function validCurrentRun(row: RunRecordRow, settings: GameSettings = getActiveSettings()): boolean {
  if (!row || row.rules_version !== CHALLENGE_VERSION || row.config_revision !== settings.revision || row.score_epoch !== settings.scoreEpoch ||
    typeof row.user_id !== 'string' || !row.user_id || !Number.isSafeInteger(row.time_ms) || row.time_ms <= 0) return false;
  try {
    const result = scoreRun({ runId: row.$id, difficulty: row.difficulty as DifficultyId,
      timeMs: row.time_ms, echoes: row.echo_count, pickups: row.pickup_count,
      spawnedItems: row.spawned_items, seed: row.seed }, settings);
    return result.timeMs === row.time_ms && result.score === row.score;
  } catch { return false; }
}
/** Competition ranking (1,1,3). Only the principal metric affects rank. */
function ranked<T extends { userId: string; rank: number }>(rows: T[], metric: (row: T) => number, descending: boolean): T[] {
  rows.sort((a, b) => (descending ? metric(b) - metric(a) : metric(a) - metric(b)) || lexical(a.userId, b.userId));
  let rank = 0;
  return rows.map((row, index) => {
    if (index === 0 || metric(row) !== metric(rows[index - 1])) rank = index + 1;
    return { ...row, rank };
  });
}
function bestRuns(rows: RunRanking[], byScore: boolean): RunRanking[] {
  const unique = new Map<string, RunRanking>();
  for (const row of rows) {
    const old = unique.get(row.userId);
    const delta = old ? (byScore ? row.score - old.score : old.timeMs - row.timeMs) : 1;
    if (!old || delta > 0 || (delta === 0 && lexical(row.runId, old.runId) < 0)) unique.set(row.userId, row);
  }
  return ranked([...unique.values()], (row) => byScore ? row.score : row.timeMs, byScore);
}
/** Current-only aggregation. Outdated rules/config epochs earn no current medals. */
export function buildCompetitionSnapshot(
  runRows: readonly RunRecordRow[], identity: PlayerIdentity, settings: GameSettings = getActiveSettings(),
): CompetitionSnapshot {
  const medals = new Map<string, { name: string; earned: Set<DifficultyId> }>();
  const runs = recordOf<RunRanking[]>(() => []);
  for (const row of [...runRows].sort((a, b) => lexical(a.$id, b.$id))) {
    if (!validCurrentRun(row, settings)) continue;
    const difficulty = row.difficulty as DifficultyId;
    const entry = medals.get(row.user_id) ?? { name: row.user_name || '匿名玩家', earned: new Set<DifficultyId>() };
    entry.earned.add(difficulty); medals.set(row.user_id, entry);
    runs[difficulty].push({ userId: row.user_id, name: row.user_name || '匿名玩家', rank: 0, difficulty,
      timeMs: row.time_ms, score: row.score, echoes: row.echo_count, pickups: row.pickup_count, runId: row.$id });
  }
  const medalRanks = ranked([...medals].map(([userId, entry]) => {
    const earned = DIFFICULTY_ORDER.filter((id) => entry.earned.has(id));
    return { userId, name: userId === identity.id ? identity.name : entry.name, rank: 0,
      weight: earned.reduce((sum, id) => sum + settings.medalWeights[id], 0), badges: earned.length, medals: earned };
  }), (row) => row.weight, true);
  const timeRanks = recordOf<RunRanking[]>(() => []), scoreRanks = recordOf<RunRanking[]>(() => []);
  const levels = recordOf<CompetitionSnapshot['personal']['levels'][DifficultyId]>(() => ({ bestTimeMs: null, timeRank: null, bestScore: null, scoreRank: null }));
  for (const difficulty of DIFFICULTY_ORDER) {
    timeRanks[difficulty] = bestRuns(runs[difficulty], false); scoreRanks[difficulty] = bestRuns(runs[difficulty], true);
    const time = timeRanks[difficulty].find((row) => row.userId === identity.id);
    const score = scoreRanks[difficulty].find((row) => row.userId === identity.id);
    levels[difficulty] = { bestTimeMs: time?.timeMs ?? null, timeRank: time?.rank ?? null,
      bestScore: score?.score ?? null, scoreRank: score?.rank ?? null };
  }
  // Sum each tier's independently selected best score; absent tiers contribute zero.
  const totals = new Map<string, TotalScoreRanking>();
  for (const difficulty of DIFFICULTY_ORDER) {
    for (const run of scoreRanks[difficulty]) {
      const entry = totals.get(run.userId) ?? { userId: run.userId,
        name: run.userId === identity.id ? identity.name : medals.get(run.userId)!.name,
        rank: 0, totalScore: 0, scores: recordOf(() => 0) };
      const totalScore = entry.totalScore + run.score;
      if (!Number.isSafeInteger(totalScore)) throw new Error('Total score arithmetic overflow');
      entry.scores[difficulty] = run.score;
      entry.totalScore = totalScore;
      totals.set(run.userId, entry);
    }
  }
  const totalScoreRanks = ranked([...totals.values()], (row) => row.totalScore, true);
  const ownTotal = totalScoreRanks.find((row) => row.userId === identity.id);
  const ownMedals = medalRanks.find((row) => row.userId === identity.id);
  return { playerId: identity.id, playerName: identity.name, configRevision: settings.revision, scoreEpoch: settings.scoreEpoch,
    medalRanks, timeRanks, scoreRanks, totalScoreRanks, personal: { weight: ownMedals?.weight ?? 0,
      badges: ownMedals?.badges ?? 0, medalRank: ownMedals?.rank ?? null,
      totalScore: ownTotal?.totalScore ?? 0, totalScoreRank: ownTotal?.rank ?? null, levels } };
}
