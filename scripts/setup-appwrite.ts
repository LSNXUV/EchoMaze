import { Client, OrderBy, Permission, Role, TablesDB, TablesDBIndexType, Users } from 'node-appwrite';
import { existsSync } from 'node:fs';
import {
  DATABASE_ID,
  DEFAULT_SETTINGS,
  RUN_TABLE_ID,
  SETTINGS_ROW_ID,
  SETTINGS_TABLE_ID,
} from '../src/game/settings-contract';

for (const file of ['.env.setup', '.env']) {
  if (existsSync(file)) {
    process.loadEnvFile(file);
    break;
  }
}

const endpoint = process.env.APPWRITE_ENDPOINT ?? process.env.VITE_APPWRITE_ENDPOINT ?? 'https://cloud.appwrite.io/v1';
const projectId = process.env.APPWRITE_PROJECT_ID ?? process.env.VITE_APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const adminUserId = process.env.APPWRITE_ADMIN_USER_ID;

if (!projectId || !apiKey) {
  console.error('缺少 APPWRITE_PROJECT_ID 或 APPWRITE_API_KEY，请先复制 .env.setup.example 为 .env.setup 并填写。');
  process.exit(1);
}

const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
const tables = new TablesDB(client);
const users = new Users(client);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function exists(task: () => Promise<unknown>): Promise<boolean> {
  try {
    await task();
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 404) return false;
    throw error;
  }
}

async function ensure(label: string, task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
    console.log(`created  ${label}`);
  } catch (error) {
    if ((error as { code?: number }).code === 409) {
      console.log(`exists   ${label}`);
      return;
    }
    throw error;
  }
}

const settingsStringColumns: Array<[string, number]> = [['payload', 100_000], ['updated_by', 64]];
const settingsIntegerColumns = ['revision', 'score_epoch'];
const runStringColumns: Array<[string, number]> = [
  ['user_id', 64], ['user_name', 64], ['difficulty', 16],
];
const runIntegerColumns = ['time_ms', 'echo_count', 'pickup_count', 'spawned_items', 'seed', 'rules_version', 'score', 'config_revision', 'score_epoch'];
const runDateColumns = ['created_at'];

async function createColumns(): Promise<void> {
  for (const [key, size] of settingsStringColumns) {
    await ensure(`${SETTINGS_TABLE_ID}.${key}`, () => tables.createStringColumn({
      databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, key, size, required: true,
    }));
  }
  for (const key of settingsIntegerColumns) {
    await ensure(`${SETTINGS_TABLE_ID}.${key}`, () => tables.createIntegerColumn({
      databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, key, required: true, min: 1, max: 2_147_483_647,
    }));
  }
  for (const [key, size] of runStringColumns) {
    await ensure(`${RUN_TABLE_ID}.${key}`, () => tables.createStringColumn({
      databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key, size, required: true,
    }));
  }
  for (const key of runIntegerColumns) {
    await ensure(`${RUN_TABLE_ID}.${key}`, () => tables.createIntegerColumn({
      databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key, required: true, min: 0, max: 2_147_483_647,
    }));
  }
  for (const key of runDateColumns) {
    await ensure(`${RUN_TABLE_ID}.${key}`, () => tables.createDatetimeColumn({
      databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key, required: true,
    }));
  }
}

async function waitForColumns(tableId: string, keys: string[]): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const table = await tables.getTable({ databaseId: DATABASE_ID, tableId });
      const ready = keys.every((key) => {
        const column = table.columns.find((entry) => (entry as { key?: string }).key === key) as { status?: string } | undefined;
        return column?.status === 'available';
      });
      if (ready) return;
    } catch (error) {
      if ((error as { code?: number }).code !== 404) throw error;
    }
    await wait(1_000);
  }
  throw new Error(`${tableId} 的列未在 60 秒内就绪，请稍后重跑脚本。`);
}

async function createIndexes(): Promise<void> {
  await waitForColumns(SETTINGS_TABLE_ID, [...settingsStringColumns.map(([key]) => key), ...settingsIntegerColumns]);
  await waitForColumns(RUN_TABLE_ID, [...runStringColumns.map(([key]) => key), ...runIntegerColumns, ...runDateColumns]);
  await ensure(`${RUN_TABLE_ID}.run_created`, () => tables.createIndex({
    databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key: 'run_created', type: TablesDBIndexType.Key,
    columns: ['created_at'], orders: [OrderBy.Desc],
  }));
  await ensure(`${RUN_TABLE_ID}.run_difficulty`, () => tables.createIndex({
    databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key: 'run_difficulty', type: TablesDBIndexType.Key,
    columns: ['difficulty'], orders: [OrderBy.Asc],
  }));
  await ensure(`${RUN_TABLE_ID}.run_epoch`, () => tables.createIndex({
    databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key: 'run_epoch', type: TablesDBIndexType.Key,
    columns: ['score_epoch'], orders: [OrderBy.Asc],
  }));
  await ensure(`${RUN_TABLE_ID}.run_current`, () => tables.createIndex({
    databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, key: 'run_current', type: TablesDBIndexType.Key,
    columns: ['rules_version', 'config_revision', 'score_epoch', 'created_at'],
    orders: [OrderBy.Asc, OrderBy.Asc, OrderBy.Asc, OrderBy.Desc],
  }));
}

async function main(): Promise<void> {
  if (await exists(() => tables.get({ databaseId: DATABASE_ID }))) {
    console.log(`exists   database ${DATABASE_ID}`);
  } else {
    await ensure('database', () => tables.create({ databaseId: DATABASE_ID, name: 'Echo Maze' }));
  }

  const settingsPermissions = [Permission.read(Role.users()), Permission.update(Role.label('admin'))];
  const runPermissions = [Permission.read(Role.users()), Permission.create(Role.users()), Permission.delete(Role.label('admin'))];

  if (await exists(() => tables.getTable({ databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID }))) {
    console.log(`exists   table ${SETTINGS_TABLE_ID}`);
  } else {
    await ensure(SETTINGS_TABLE_ID, () => tables.createTable({
      databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, name: 'Game Settings',
      permissions: settingsPermissions, rowSecurity: false,
    }));
  }
  if (await exists(() => tables.getTable({ databaseId: DATABASE_ID, tableId: RUN_TABLE_ID }))) {
    console.log(`exists   table ${RUN_TABLE_ID}`);
  } else {
    await ensure(RUN_TABLE_ID, () => tables.createTable({
      databaseId: DATABASE_ID, tableId: RUN_TABLE_ID, name: 'Run Records',
      permissions: runPermissions, rowSecurity: false,
    }));
  }

  await createColumns();
  await createIndexes();

  await ensure(`${SETTINGS_TABLE_ID}/${SETTINGS_ROW_ID}`, () => tables.createRow({
    databaseId: DATABASE_ID, tableId: SETTINGS_TABLE_ID, rowId: SETTINGS_ROW_ID,
    data: {
      payload: JSON.stringify(DEFAULT_SETTINGS),
      revision: DEFAULT_SETTINGS.revision,
      score_epoch: DEFAULT_SETTINGS.scoreEpoch,
      updated_by: 'setup',
    },
    permissions: settingsPermissions,
  }));

  if (adminUserId) {
    const target = await users.get({ userId: adminUserId });
    const labels = [...new Set([...target.labels, 'admin'])];
    await users.updateLabels({ userId: adminUserId, labels });
    console.log(`admin    ${adminUserId} -> labels: ${labels.join(', ')}`);
  } else {
    console.log('提示：管理员首次 Google 登录后，将其用户 ID 填入 .env.setup 的 APPWRITE_ADMIN_USER_ID 并重跑，或在 Appwrite 控制台手动添加 admin 标签。');
  }

  console.log('完成。前端还需要 .env.local 中的 VITE_APPWRITE_ENDPOINT 与 VITE_APPWRITE_PROJECT_ID。');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
