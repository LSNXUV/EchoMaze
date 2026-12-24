import './styles.css';
import './admin.css';
import { installAdminShortcut } from './ui/admin-shortcut';
installAdminShortcut();
import { AdminService, type RecordFilter } from './admin-service';
import { authFailed, currentUser, displayName, loginWithGoogle, logout } from './auth';
import { cloudConfigured, isAdministrator, probeCloudHealth } from './game/cloud';
void probeCloudHealth();
import { DIFFICULTIES, type DifficultyId } from './game/config';
import { CHALLENGE_VERSION, DEFAULT_SETTINGS, DIFFICULTY_FIELDS, ITEM_TYPES, SCORE_FIELDS, validateSettings, type GameSettings } from './game/settings-contract';
import { formatTimeMs, formatNumber } from './ui/competition-view';
import type { RunRecordRow } from './game/competition';
import { AdminMediaEditor } from './ui/admin-media';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const service = new AdminService();
let saved: GameSettings, draft: GameSettings, busy = false, pageIndex = 0, total = 0, refreshToken = 0;
let rows: RunRecordRow[] = [], cursors: Array<string | undefined> = [undefined];
const selected = new Set<string>();
const status = (text: string, error = false) => { $('admin-status').textContent = text; $('admin-status').classList.toggle('is-error', error); };
const mediaEditor = new AdminMediaEditor({ service, busy: () => busy, setBusy, confirm: confirmAction, status,
  saved: (settings) => {
    // Retain the expected parameter revision so a concurrent parameter edit
    // cannot be accidentally overwritten after saving only the media draft.
    if (saved) { saved.media = structuredClone(settings.media); saved.mediaRevision = settings.mediaRevision; }
    draft.media = structuredClone(settings.media); draft.mediaRevision = settings.mediaRevision;
    paintVersion(); paintDirty();
  },
});
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => {
  const element = document.createElement(tag); element.textContent = text; element.className = cls; return element;
};
function setBusy(value: boolean): void {
  busy = value;
  document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('#admin-workspace input, #admin-workspace button, #admin-workspace select').forEach((control) => { control.disabled = value; });
  $('admin-workspace').setAttribute('aria-busy', String(value));
  if (!value) { paintDirty(); mediaEditor.paintDirty(); paintSelection(); $('records-prev').toggleAttribute('disabled', pageIndex === 0); $('records-next').toggleAttribute('disabled', !cursors[pageIndex + 1]); }
}
function paintVersion(): void {
  $('admin-version').textContent = `参数 R${saved.revision} / 成绩批次 ${saved.scoreEpoch}`;
}
function isDirty(): boolean { return Boolean(saved && draft && JSON.stringify({ ...saved, media: undefined, mediaRevision: undefined }) !==
  JSON.stringify({ ...draft, media: undefined, mediaRevision: undefined })); }
function paintDirty(): void {
  $('config-dirty').textContent = isDirty() ? '有未保存的修改' : '未修改配置';
  $('save-settings').toggleAttribute('disabled', busy || !isDirty());
}
function numericField(parent: HTMLElement, key: string, label: string, value: number, min: number, max: number, step: number, hint: string, update: (value: number) => void): void {
  const wrap = node('label', '', 'admin-field'), name = node('span', label);
  const input = node('input'); input.type = 'number'; input.id = `field-${key}`;
  input.value = String(value); input.min = String(min); input.max = String(max); input.step = String(step); input.required = true;
  input.inputMode = step === 1 ? 'numeric' : 'decimal';
  input.addEventListener('input', () => {
    update(input.value === '' ? Number.NaN : Number(input.value));
    input.setAttribute('aria-invalid', String(!input.checkValidity()));
    $('config-error').hidden = true; paintDirty(); paintSummaries();
  });
  wrap.append(name, input);
  if (hint) { const description = node('small', hint); description.id = `${input.id}-hint`; input.setAttribute('aria-describedby', description.id); wrap.append(description); }
  parent.append(wrap);
}
function paintSummaries(): void {
  const id = $('admin-difficulty') as HTMLSelectElement, cfg = draft.difficulties[id.value as DifficultyId];
  $('config-summary').textContent = `${cfg.cols} × ${cfg.rows} / ${cfg.hunters} 只怪物 / 候选道具 ${cfg.items}`;
  const sum = ITEM_TYPES.reduce((value, kind) => value + (cfg.itemWeights[kind] || 0), 0);
  const labels = ['冰冻', '加速', '穿墙'];
  $('item-weight-summary').textContent = sum ? ITEM_TYPES.map((kind, i) => `${labels[i]} ${Math.round(cfg.itemWeights[kind] / sum * 100)}%`).join(' / ') : '至少一个类型权重必须大于 0';
}
function paintFields(): void {
  const id = ($('admin-difficulty') as HTMLSelectElement).value as DifficultyId, config = draft.difficulties[id];
  for (const name of ['world-fields', 'item-fields', 'echo-fields', 'score-fields']) $(name).replaceChildren();
  for (const field of DIFFICULTY_FIELDS) {
    const group = field.key.startsWith('item') || field.key === 'items' ? 'item-fields' : field.key.startsWith('pulse') || field.key === 'revealDuration' ? 'echo-fields' : 'world-fields';
    numericField($(group), String(field.key), field.label, config[field.key] as number, field.min, field.max, field.step, field.hint ?? '', (value) => { (config as unknown as Record<string, number>)[field.key] = value; });
  }
  ITEM_TYPES.forEach((kind, i) => numericField($('item-fields'), `weight-${kind}`, `${['冰冻', '加速', '穿墙'][i]}权重`, config.itemWeights[kind], 0, 1000, 1, '', (value) => { config.itemWeights[kind] = value; }));
  numericField($('score-fields'), 'medal-weight', '通关勋章权重', draft.medalWeights[id], 1, 1000, 1, '同关重复通关不会叠加', (value) => { draft.medalWeights[id] = value; });
  for (const field of SCORE_FIELDS) numericField($('score-fields'), field.key, field.label, draft.scoreRules[id][field.key], field.min, field.max, 1, '', (value) => { draft.scoreRules[id][field.key] = value; });
  paintVersion(); paintSummaries(); paintDirty();
}
async function confirmAction(title: string, description: string, phrase = false): Promise<boolean> {
  const dialog = $('confirm-dialog') as HTMLDialogElement, accept = $('confirm-accept') as HTMLButtonElement;
  $('confirm-title').textContent = title; $('confirm-description').textContent = description;
  $('confirm-phrase-label').hidden = !phrase; ($('confirm-phrase') as HTMLInputElement).value = ''; accept.disabled = phrase;
  const input = $('confirm-phrase') as HTMLInputElement;
  const update = () => { accept.disabled = phrase && input.value !== '清空全部成绩'; };
  input.addEventListener('input', update);
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => { input.removeEventListener('input', update); resolve(dialog.returnValue === 'confirm'); }, { once: true }));
}
function safeDate(value: string): string { const date = new Date(value); return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString('zh-CN', { hour12: false }); }
function paintSelection(): void {
  const button = $('delete-selected') as HTMLButtonElement; button.disabled = busy || selected.size === 0;
  button.textContent = selected.size ? `删除选中（${selected.size}）` : '删除选中';
}

function paintRecords(): void {
  const host = $('records-table'); host.replaceChildren();
  $('records-count').textContent = `共 ${total} 条记录 · 本页 ${rows.length} 条 · 选中 ${selected.size} 条`;
  $('records-page').textContent = `第 ${pageIndex + 1} 页 / 每页 25 条`;
  $('records-prev').toggleAttribute('disabled', pageIndex === 0 || busy);
  $('records-next').toggleAttribute('disabled', !cursors[pageIndex + 1] || busy);
  if (!rows.length) { host.append(node('p', '暂无符合条件的通关记录。', 'admin-empty')); paintSelection(); return; }
  const scroll = node('div', '', 'table-scroll'); scroll.tabIndex = 0; scroll.setAttribute('aria-label', '全员通关记录，可横向滚动查看全部字段');
  const table = node('table', '', 'competition-table admin-records-table'); table.append(node('caption', '全员通关记录，成绩不可编辑'));
  const head = node('thead'), header = node('tr');
  for (const title of ['选择', '玩家', '难度', '用时', '分数', '回声', '拾取', '参数', '完成时间', '操作']) { const th = node('th', title); th.scope = 'col'; header.append(th); }
  const selectAll = node('input'); selectAll.type = 'checkbox'; selectAll.setAttribute('aria-label', '选择本页全部记录');
  selectAll.checked = rows.every((row) => selected.has(row.$id)); selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
  selectAll.addEventListener('change', () => { rows.forEach((row) => { if (selectAll.checked) selected.add(row.$id); else selected.delete(row.$id); }); paintRecords(); });
  header.children[0].replaceChildren(selectAll); head.append(header); table.append(head);
  const body = node('tbody');
  for (const row of rows) {
    const line = node('tr'), td = node('td'), checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.checked = selected.has(row.$id);
    checkbox.setAttribute('aria-label', `选择 ${row.user_name} 的 ${safeDate(row.created_at)} 成绩`);
    checkbox.addEventListener('change', () => { if (checkbox.checked) selected.add(row.$id); else selected.delete(row.$id); paintSelection(); selectAll.checked = rows.every((r) => selected.has(r.$id)); selectAll.indeterminate = selected.size > 0 && !selectAll.checked; $('records-count').textContent = `共 ${total} 条记录 · 本页 ${rows.length} 条 · 选中 ${selected.size} 条`; });
    td.append(checkbox); line.append(td);
    const current = row.rules_version === CHALLENGE_VERSION && row.config_revision === saved.revision && row.score_epoch === saved.scoreEpoch;
    const fields = [row.user_name || '匿名玩家', DIFFICULTIES[row.difficulty as DifficultyId]?.label ?? '未知难度', formatTimeMs(row.time_ms), formatNumber(row.score), String(row.echo_count), `${row.pickup_count}/${row.spawned_items}`, `R${row.config_revision} / ${row.score_epoch}${current ? '' : ' · 失效'}`, safeDate(row.created_at)];
    fields.forEach((text, i) => { const cell = node('td', text, i >= 2 && i <= 6 ? 'mono' : ''); if (i === 0) cell.title = `用户 ${row.user_id} · 成绩 ${row.$id} · 地图种子 ${row.seed}`; line.append(cell); });
    const actions = node('td'), remove = node('button', '删除', 'btn-danger'); remove.disabled = busy;
    remove.setAttribute('aria-label', `删除 ${row.user_name} 的该条通关成绩`); remove.addEventListener('click', () => { void deleteSelection([row.$id]); }); actions.append(remove); line.append(actions); body.append(line);
  }
  table.append(body); scroll.append(table); host.append(scroll); paintSelection();
}
function filter(): RecordFilter { return { difficulty: ($('records-difficulty') as HTMLSelectElement).value, version: ($('records-version') as HTMLSelectElement).value as RecordFilter['version'] }; }
async function loadRecords(reset = false): Promise<void> {
  if (reset) { pageIndex = 0; cursors = [undefined]; }
  const token = ++refreshToken; selected.clear(); $('records-table').setAttribute('aria-busy', 'true'); $('records-count').textContent = '正在读取通关记录…';
  try {
    const page = await service.listRecords(filter(), saved, cursors[pageIndex]);
    if (token !== refreshToken) return;
    rows = page.rows; total = page.total;
    cursors[pageIndex + 1] = page.nextCursor ?? undefined;
    if (!rows.length && pageIndex > 0) { pageIndex--; await loadRecords(); return; }
    paintRecords();
  } catch (error) { if (token === refreshToken) status(`成绩读取失败：${(error as Error).message}`, true); }
  finally { if (token === refreshToken) $('records-table').setAttribute('aria-busy', 'false'); }
}
async function deleteSelection(ids: string[]): Promise<void> {
  if (busy || !ids.length || !await confirmAction('删除通关成绩', `将永久删除 ${ids.length} 条所选成绩，无法恢复。对应玩家的当前排名与勋章将重新计算。`)) return;
  setBusy(true);
  try { const deleted = await service.deleteRecords(ids); status(`已删除 ${deleted} 条通关成绩。`); await loadRecords(); }
  catch (error) { status(`删除未全部完成：${(error as Error).message}`, true); await loadRecords(true); }
  finally { setBusy(false); }
}
async function clearAll(): Promise<void> {
  if (busy || !await confirmAction('清空全部通关成绩', '将删除所有玩家当前及已失效参数的通关成绩，不受页面筛选影响。清空会开启新成绩批次，未结束的旧对局成绩不会重新回到榜上。不可恢复。', true)) return;
  setBusy(true);
  try {
    const result = await service.clearRecords(saved.revision, saved.scoreEpoch);
    saved = result.settings; draft.scoreEpoch = saved.scoreEpoch;
    draft.media = structuredClone(saved.media); draft.mediaRevision = saved.mediaRevision; mediaEditor.acceptSnapshot(saved);
    status(`已清空 ${result.deleted} 条成绩，开启成绩批次 ${saved.scoreEpoch}。`); paintVersion(); await loadRecords(true);
  } catch (error) {
    status(`清空未全部完成：${(error as Error).message}。请刷新确认剩余成绩后重试。`, true);
    try { const latest = await service.readSettings(); saved.scoreEpoch = latest.scoreEpoch; draft.scoreEpoch = latest.scoreEpoch; paintVersion(); await loadRecords(true); } catch { /* original error stays visible */ }
  } finally { setBusy(false); }
}
async function save(): Promise<void> {
  if (busy || !isDirty()) return;
  try {
    validateSettings(draft);
    const invalid = document.querySelector<HTMLInputElement>('#config-form input:invalid');
    if (invalid) { invalid.focus(); invalid.reportValidity(); return; }
  } catch (error) { $('config-error').hidden = false; $('config-error').textContent = (error as Error).message; return; }
  if (!await confirmAction('保存关卡参数', `将发布参数 R${saved.revision + 1}。当前所有参数下的成绩将不再参与新排名，但不会自动删除。进行中的对局不改动，下次开局使用新参数。`)) return;
  setBusy(true);
  try {
    saved = await service.saveSettings(draft, saved.revision); draft = structuredClone(saved);
    mediaEditor.acceptSnapshot(saved);
    status(`已保存参数 R${saved.revision}，下一局开始生效。成绩未删除。`); paintFields();
    await loadRecords(true);
  } catch (error) { status(`保存失败：${(error as Error).message}`, true); }
  finally { setBusy(false); }
}
async function reloadSettings(): Promise<void> {
  if (busy || ((isDirty() || mediaEditor.isDirty()) && !await confirmAction('放弃未保存修改', '重新读取将放弃本页未保存的关卡与素材修改。'))) return;
  mediaEditor.stopPreview(); setBusy(true);
  try { saved = await service.readSettings(); draft = structuredClone(saved); mediaEditor.acceptSnapshot(saved, true); paintFields(); status(`已读取参数 R${saved.revision} / 素材 M${saved.mediaRevision}。`); await loadRecords(true); }
  catch (error) { status(`读取失败：${(error as Error).message}`, true); }
  finally { setBusy(false); }
}
const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')];
function switchTab(name: string): void {
  for (const tab of tabs) { const active = tab.dataset.adminTab === name; tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1; }
  $('config-panel').hidden = name !== 'config'; $('media-panel').hidden = name !== 'media'; $('records-panel').hidden = name !== 'records';
  if (name !== 'media') mediaEditor.stopPreview();
  if (name === 'records') void loadRecords(true);
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => switchTab(tab.dataset.adminTab!));
  tab.addEventListener('keydown', (event) => {
    const next = event.key === 'ArrowRight' ? (i + 1) % tabs.length : event.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return; event.preventDefault(); tabs[next].click(); tabs[next].focus();
  });
});
$('config-form').addEventListener('submit', (event) => { event.preventDefault(); void save(); });
$('admin-difficulty').addEventListener('change', paintFields);
$('reload-settings').addEventListener('click', () => { void reloadSettings(); });
$('reload-media').addEventListener('click', () => { void reloadSettings(); });
$('reset-difficulty').addEventListener('click', async () => {
  if (busy || !await confirmAction('恢复本关默认值', '只在表单中恢复该关默认参数，点击保存后才会生效。')) return;
  const id = ($('admin-difficulty') as HTMLSelectElement).value as DifficultyId;
  draft.difficulties[id] = structuredClone(DEFAULT_SETTINGS.difficulties[id]); draft.medalWeights[id] = DEFAULT_SETTINGS.medalWeights[id]; draft.scoreRules[id] = { ...DEFAULT_SETTINGS.scoreRules[id] }; paintFields();
});
$('records-refresh').addEventListener('click', () => { void loadRecords(true); });
$('records-difficulty').addEventListener('change', () => { void loadRecords(true); });
$('records-version').addEventListener('change', () => { void loadRecords(true); });
$('records-prev').addEventListener('click', () => { if (!busy && pageIndex > 0) { pageIndex--; void loadRecords(); } });
$('records-next').addEventListener('click', () => { if (!busy && cursors[pageIndex + 1]) { pageIndex++; void loadRecords(); } });
$('delete-selected').addEventListener('click', () => { void deleteSelection([...selected]); });
$('clear-records').addEventListener('click', () => { void clearAll(); });
window.addEventListener('beforeunload', (event) => { if (isDirty() || mediaEditor.isDirty()) { event.preventDefault(); event.returnValue = ''; } });
async function boot(): Promise<void> {
  status('正在验证管理员权限…'); $('admin-workspace').hidden = true; $('admin-denied').hidden = true; $('admin-logout').hidden = true;
  try {
    const user = await currentUser();
    if (!user) {
      const health = await probeCloudHealth();
      $('admin-denied').hidden = false;
      $('denied-message').textContent = !cloudConfigured() || !health.ok ? '尚未连接云端后端，管理台不可用。'
        : authFailed() ? 'Google 登录失败，请重试。' : '请使用 Google 登录管理员账号。';
      status('未登录或后端未配置。', true); return;
    }
    $('admin-account').textContent = `${displayName(user)} · ${user.email.split('@')[0]}`;
    console.info(`[Cloudflare D1] signed in · ${user.id} · ${user.email}`);
    $('admin-logout').hidden = false;
    if (!isAdministrator(user)) { $('admin-denied').hidden = false; status('当前账号没有管理员权限。', true); return; }
    await service.authenticate();
    saved = await service.readSettings(); draft = structuredClone(saved); $('admin-workspace').hidden = false;
    mediaEditor.acceptSnapshot(saved, true); paintFields(); status(`管理员验证通过 · 参数 R${saved.revision} / 素材 M${saved.mediaRevision}`); await loadRecords(true);
  } catch (error) {
    $('admin-denied').hidden = false; $('denied-message').textContent = '读取配置失败，请确认 Cloudflare D1 表结构与绑定已配置。'; status((error as Error).message, true);
  }
}
$('admin-login').addEventListener('click', () => {
  try { loginWithGoogle(); } catch (error) { status((error as Error).message, true); }
});
$('admin-logout').addEventListener('click', () => { void logout().then(() => location.reload()); });
$('retry-auth').addEventListener('click', () => { void boot(); });
void boot();
