export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

export interface DbRunRow {
  id: string;
  user_id: string;
  user_name: string;
  difficulty: string;
  time_ms: number;
  echo_count: number;
  pickup_count: number;
  spawned_items: number;
  seed: number;
  rules_version: number;
  score: number;
  config_revision: number;
  score_epoch: number;
  created_at: string;
}

export interface ApiRunRecordRow {
  $id: string;
  user_id: string;
  user_name: string;
  difficulty: string;
  time_ms: number;
  echo_count: number;
  pickup_count: number;
  spawned_items: number;
  seed: number;
  rules_version: number;
  score: number;
  config_revision: number;
  score_epoch: number;
  created_at: string;
}

export function toRunRecordRow(row: DbRunRow): ApiRunRecordRow {
  return {
    $id: row.id,
    user_id: row.user_id,
    user_name: row.user_name,
    difficulty: row.difficulty,
    time_ms: Number(row.time_ms),
    echo_count: Number(row.echo_count),
    pickup_count: Number(row.pickup_count),
    spawned_items: Number(row.spawned_items),
    seed: Number(row.seed),
    rules_version: Number(row.rules_version),
    score: Number(row.score),
    config_revision: Number(row.config_revision),
    score_epoch: Number(row.score_epoch),
    created_at: row.created_at,
  };
}

export interface AdminCursor {
  createdAt: string;
  id: string;
}

export function encodeAdminCursor(createdAt: string, id: string): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ c: createdAt, i: id }));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeAdminCursor(raw: string | null): AdminCursor | null {
  if (!raw) return null;
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { c?: unknown; i?: unknown };
    if (typeof parsed.c !== 'string' || typeof parsed.i !== 'string' || !parsed.c || !parsed.i) return null;
    return { createdAt: parsed.c, id: parsed.i };
  } catch {
    return null;
  }
}
