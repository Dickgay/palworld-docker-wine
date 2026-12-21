'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const mods = require('./mods');
const { dockerctl, run } = require('./dockerctl');
const { DATA_DIR, loadServers, appendHistory } = require('./config');
const { listJobs } = require('./deploy');
const staging = require('./stagingtest');
const { PalApi } = require('./palapi');

const script = fs.readFileSync(path.join(__dirname, 'workshop.sh'), 'utf8').replace(/\r/g, '');
const root = '/palworld/Pal/Binaries/Win64/Mods';
const hour = 3600000;
const jobs = new Map();
const mutations = new Map();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const now = () => new Date().toISOString();
const numeric = id => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id);
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

function file(s) {
  return path.join(DATA_DIR, 'workshop-' + Buffer.from(s.id).toString('base64url') + '.json');
}
function read(s) {
  if (!fs.existsSync(file(s))) return { enabled: false, excluded: [], items: [] };
  return JSON.parse(fs.readFileSync(file(s), 'utf8'));
}
function write(s, data) {
  fs.writeFileSync(file(s) + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(file(s) + '.tmp', file(s));
}
function status(s) {
  return { ...read(s), running: jobs.get(s.id) || null };
}
function configure(s, body) {
  const data = read(s);
  if (jobs.has(s.id)) fail('任务进行中，请稍后修改');
  if (typeof body.enabled !== 'boolean' || !Array.isArray(body.excluded) ||
      body.excluded.length > 1000 || !body.excluded.every(numeric)) fail('自动更新设置无效', 400);
  if (body.enabled && s.flavor !== 'wine') fail('仅支持 Wine 专服');
  data.enabled = body.enabled;
  data.excluded = [...new Set(body.excluded)];
  write(s, data);
  return status(s);
}

// Avoid shell interpolation of input from Workshop metadata or HTTP clients.
async function game(s, ...args) {
  const result = await dockerctl.execInput(s.containerName, ['bash', '-s', '--', ...args], script);
  if (result.code !== 0) fail(result.code === 3 ? '检测到本地脚本或配置差异，已保护原文件' : '模组文件检查失败');
  return result.stdout;
}
function inventory(text, ini) {
  const lines = ini.split(/\r?\n/).map(x => x.trim());
  const active = new Set(lines.filter(x => x.startsWith('ActiveModList=')).map(x => x.slice(14).trim()));
  const enabled = lines.some(x => /^bGlobalEnableMod\s*=\s*true$/i.test(x));
  const result = [];
  for (const line of text.trim().split('\n')) {
    const [id, local, payload] = line.trim().split(' ');
    if (!numeric(id)) continue;
    let info = {};
    try { info = mods.parseInfo(Buffer.from(payload, 'base64').toString()); } catch { /* visible but ineligible */ }
    const pkg = info.PackageName;
    const ok = typeof pkg === 'string' && /^[\w-][\w.-]*$/.test(pkg) && info.InstallRule?.some?.(r => r?.IsServer === true);
    result.push({ id, pkg: ok ? pkg : '', local, version: String(info.Version || '—'),
      active: !!(ok && enabled && active.has(pkg)), supported: !!ok });
  }
  return result;
}
async function installed(s) {
  const ini = await dockerctl.exec(s.containerName, ['cat', root + '/PalModSettings.ini']);
  return inventory(await game(s, 'inspect'), ini);
}
function compare(rows, details) {
  return rows.map(row => {
    const remote = details.find(d => d.id === row.id && d.appId === 1623730);
    const latest = remote?.manifest;
    const reason = !row.supported ? '未识别专服格式' : !row.active ? '未启用' :
      !numeric(row.local) ? '本地清单缺失' : !numeric(latest) ? '工坊版本未知' : null;
    return { ...row, title: remote?.title || row.pkg || row.id, updated: remote?.timeUpdated,
      latest, reason, available: !reason && latest !== row.local };
  });
}
function select(items, excluded, id) {
  return items.filter(x => x.available && (id ? x.id === id : !excluded.includes(x.id)));
}
async function scan(s) {
  const rows = await installed(s);
  const details = [];
  for (let i = 0; i < rows.length; i += 80) {
    details.push(...await mods.getDetails(rows.slice(i, i + 80).map(x => x.id)));
  }
  return compare(rows, details);
}
function idle(players, metrics) {
  return Array.isArray(players?.players) && players.players.length === 0 && metrics?.currentplayernum === 0;
}
async function ensureIdle(s, api, startedAt) {
  const state = await dockerctl.containerState(s.containerName);
  if (state.status !== 'running' || state.startedAt !== startedAt || await mods.readSafeMode(s)) fail('容器状态改变或处于安全模式，已暂停');
  if (mods.pendingModChanges(s, startedAt).length) fail('有待重启的模组变更，请先完成部署');
  const [players, metrics] = await Promise.all([api.players(), api.metrics()]);
  if (!idle(players, metrics)) fail('有玩家在线或人数未知，暂缓更新');
}
function validatePackage(info, item, active) {
  if (info.PackageName !== item.pkg || !info.Version ||
      !info.InstallRule?.some?.(r => r?.IsServer === true)) fail('新版本的包名或专服支持发生变化');
  if ((info.Dependencies || []).some(dep => !active.has(dep))) fail('新版本缺少已启用的前置模组');
}
async function stage(s, tx, item, active) {
  const creds = mods.steamCreds(s);
  if (!creds) fail('请先在模组页登录 Steam');
  const dir = '/palworld/.manager-updates/' + tx + '/new/' + item.id;
  const download = await mods.runDepotDownloader(s, '-app 1623730 -pubfile ' + item.id + ' -dir ' + dir, creds);
  if (download.code !== 0) fail('下载失败，请检查 Steam 登录状态和网络');
  const info = mods.parseInfo(await dockerctl.exec(s.containerName, ['cat', dir + '/Info.json']));
  validatePackage(info, item, active);
  await game(s, 'prepare', tx, item.id, item.pkg, item.latest);
  return String(info.Version);
}

// A stopped container cannot run docker exec. Reuse its exact local image,
// game user and volumes in a network-isolated, short-lived helper.
async function offline(s, tx, action, ids = []) {
  const { stdout } = await run('docker', ['inspect', '-f', '{{.Image}}', s.containerName]);
  if (!/^sha256:[a-f0-9]{64}$/.test(stdout.trim())) fail('无法确认游戏镜像');
  await run('docker', ['run', '--rm', '--network', 'none', '--volumes-from', s.containerName,
    '--entrypoint', '/bin/bash', stdout.trim(), '-c', script, 'workshop', action, tx, ...ids], 900000);
}

async function healthy(s, api, items) {
  const deadline = Date.now() + 16 * 60000;
  while (Date.now() < deadline) {
    await sleep(8000);
    if (await mods.readSafeMode(s)) fail('游戏进入安全模式');
    let info;
    try { info = await api.info(); } catch { continue; }
    if (!info?.version) continue;
    for (const item of items) {
      const target = root + '/ManagedMods/' + item.pkg + '/Info.json';
      const loaded = mods.parseInfo(await dockerctl.exec(s.containerName, ['cat', target]));
      if (loaded.PackageName !== item.pkg || String(loaded.Version) !== item.nextVersion) fail('重启后未加载预期版本');
    }
    return;
  }
  fail('等待游戏服恢复超时');
}
const dockerStart = s => run('docker', ['start', s.containerName]);
async function rollback(s, tx) {
  const state = await dockerctl.containerState(s.containerName);
  if (state.status === 'running') {
    const api = new PalApi(s);
    let players;
    try { players = await api.players(); } catch { /* crashed startup */ }
    if (players && players.players?.length !== 0) fail('玩家已进入，需手动恢复模组');
    if (players) await api.save();
  }
  await dockerctl.composeStop(s);
  await offline(s, tx, 'rollback');
  await dockerStart(s);
  await healthy(s, new PalApi(s), []);
}


// The transaction marker is written before stopping the server, so a panel
// restart during cutover can recover the previous files.
async function execute(s, mode, id, data) {
  const phase = text => jobs.set(s.id, text);
  if (data.transaction) {
    phase('正在恢复中断的模组更新');
    await rollback(s, data.transaction);
    delete data.transaction;
    data.enabled = false;
    return '已恢复中断的更新，自动更新已暂停';
  }
  const state = await dockerctl.containerState(s.containerName);
  if (state.status !== 'running' || await mods.readSafeMode(s)) fail('游戏服已停止或处于安全模式');
  data.items = await scan(s);
  data.checkedAt = now();
  write(s, data);
  const items = select(data.items, data.excluded, id);
  if (mode === 'check') return '已检查，发现 ' + data.items.filter(x => x.available).length + ' 个更新';
  if (!items.length) return id ? '此模组当前没有可用更新' : '没有需要安装的更新';
  const api = new PalApi(s);
  await ensureIdle(s, api, state.startedAt);
  const tx = randomUUID();
  const active = new Set(data.items.filter(x => x.active).map(x => x.pkg));
  await game(s, 'init', tx);
  try {
    for (const item of items) {
      phase('正在下载并检查 ' + item.title);
      try { item.nextVersion = await stage(s, tx, item, active); }
      catch (e) {
        if (e.status === 409) fail(item.title + ' · ' + e.message);
        fail(item.title + ' · 下载或校验失败，已保留旧版');
      }
    }
    const current = await installed(s);
    if (!items.every(i => current.some(row => row.active && row.id === i.id && row.pkg === i.pkg && row.local === i.local))) {
      fail('下载期间已安装的模组发生变化');
    }
    phase('正在确认在线人数并保存世界');
    await ensureIdle(s, api, state.startedAt);
    await api.save();
    await ensureIdle(s, api, state.startedAt);
  } catch (e) {
    await game(s, 'discard', tx).catch(() => {});
    throw e;
  }
  data.transaction = tx;
  write(s, data);
  try {
    phase('正在停服、备份世界和模组并替换文件');
    await dockerctl.composeStop(s);
    await offline(s, tx, 'apply', items.map(i => i.id));
    phase('正在启动游戏服并核对模组版本');
    await dockerStart(s);
    await healthy(s, api, items);
  } catch {
    phase('正在回滚模组并恢复游戏服');
    data.enabled = false;
    try { await rollback(s, tx); }
    catch { fail('恢复未完成，自动更新已暂停。请检查 server/.manager-updates/' + tx); }
    delete data.transaction;
    fail('更新未通过验证，已回滚并重启，自动更新已暂停');
  }
  delete data.transaction;
  data.lastApplied = now();
  data.snapshot = tx;
  const reg = mods.readRegistry();
  for (const item of items) {
    Object.assign(item, { version: item.nextVersion, local: item.latest, available: false });
    const entry = reg[s.id + ':official:' + item.id];
    if (entry) Object.assign(entry, { title: item.title, packageName: item.pkg, installedAt: now() });
  }
  write(s, data);
  mods.writeRegistry(reg);
  await game(s, 'finish', tx).catch(() => {});
  return '已更新并验证 ' + items.map(i => i.title).join('、');
}

function start(s, mode, id) {
  if (s.flavor !== 'wine') fail('仅支持 Wine 专服');
  if (!['check', 'apply', 'auto', 'recover'].includes(mode) || (id !== undefined && !numeric(id))) fail('任务参数无效', 400);
  if (jobs.has(s.id) || mutations.get(s.id) || listJobs(s.id).some(j => j.status === 'running') ||
      staging.status().running) fail('有其他任务进行中，请稍后再试');
  const data = read(s);
  if (mode === 'auto' && !data.enabled) return;
  if (mode === 'recover' && !data.transaction) return;
  if (data.transaction && mode !== 'recover') fail('上次任务未完成，请先恢复');
  jobs.set(s.id, '正在检查 Steam 创意工坊');
  data.attempt = now();
  return (async () => {
    try {
      data.message = await execute(s, mode, id, data);
      data.error = false;
    } catch (e) {
      data.error = true;
      data.message = e.status === 409 ? e.message : '任务未完成，请检查 Steam 网络、游戏 REST 和容器状态';
    } finally {
      jobs.delete(s.id);
      write(s, data);
      appendHistory('workshop', { serverId: s.id, mode, message: data.message, error: data.error });
    }
    return data;
  })();
}

function guard(req, res, next) {
  if (['GET', 'HEAD'].includes(req.method) || req.path.startsWith('/workshop-updates')) return next();
  const id = req.params.id;
  if (jobs.has(id)) return res.status(409).json({ error: '模组更新中，请稍后操作' });
  mutations.set(id, (mutations.get(id) || 0) + 1);
  const done = () => mutations.set(id, Math.max(0, mutations.get(id) - 1));
  res.once('close', done);
  next();
}
function schedule() {
  function tick(boot = false) {
    for (const s of loadServers().servers.filter(s => s.flavor === 'wine')) {
      try {
        const data = read(s);
        const recovery = boot && data.transaction;
        if (!recovery && (!data.enabled || data.transaction || Date.now() - (Date.parse(data.attempt) || 0) < hour)) continue;
        const work = start(s, recovery ? 'recover' : 'auto');
        work?.catch(() => console.error('模组更新状态写入失败', s.id));
      } catch { /* competing tasks are retried on the next tick */ }
    }
  }
  setTimeout(() => tick(true), 10000).unref();
  setInterval(() => tick(), 60000).unref();
}
module.exports = { status, configure, start, guard, schedule, compare, select, inventory, validatePackage, idle, jobs };
