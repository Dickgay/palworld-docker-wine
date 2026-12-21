/* Palworld Manager SPA */
'use strict';

const state = {
  servers: [],
  serverId: null,
  tab: 'overview',
  settings: null,      // /settings payload for current server
  pending: {},         // env -> new value (null = reset to default)
  canned: { announcements: [], rebootCountdown: [], rebootComplete: [] },
  job: null,           // active/last deploy job
  jobTimer: null,
  pollTimer: null,
};

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

// ---------------------------------------------------------------- helpers
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toast-box').appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Only translate display text. Docker statuses, enum values and API identifiers stay unchanged.
const labels = {
  created: '已创建', restarting: '重启中', running: '运行中', removing: '移除中',
  paused: '已暂停', exited: '已停止', dead: '异常退出', missing: '尚未创建', unknown: '未知',
  healthy: '正常', unhealthy: '异常', starting: '启动中', none: '未配置健康检查',
  succeeded: '成功', failed: '失败', reboot: '重启', start: '启动',
  'settings+reboot': '应用设置并重启', 'settings+start': '应用设置并启动', 'settings-only': '仅保存设置',
  workshop: '创意工坊', upload: '手动上传', nexus: 'Nexus', official: '官方格式', pak: 'pak',
};
function displayLabel(key) {
  return esc(Object.hasOwn(labels, key) ? labels[key] : key);
}

const optionsZh = {
  DIFFICULTY: { None: '自定义', Casual: '休闲', Normal: '普通', Hard: '困难' },
  RANDOMIZER_TYPE: { None: '关闭', Region: '区域内随机', All: '全地图随机' },
  DEATH_PENALTY: { None: '不掉落', Item: '仅物品', ItemAndEquipment: '物品和装备', All: '全部（含帕鲁）' },
  LOG_FORMAT_TYPE: { default: '默认', Text: '文本', Json: 'JSON（Json）', json: 'JSON（json）',
    logfmt: '键值对（logfmt）', colored: '彩色文本', plain: '纯文本' },
  LOG_LEVEL: { DEBUG: '调试', INFO: '信息', WARN: '警告', ERROR: '错误', OFF: '关闭' },
};

function displaySetting(set, value) {
  if (value == null) return '—';
  if (set?.type === 'boolean') return String(value).toLowerCase() === 'true' ? '开启' : '关闭';
  const names = optionsZh[set?.env];
  return esc(names && Object.hasOwn(names, value) ? names[value] : value);
}

function fmtUptime(sec) {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分钟` : `${m} 分钟`;
}

function confirmModal({ title, body, confirmText = '确认', danger = false }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="modal-back">
        <div class="modal">
          <h3>${esc(title)}</h3>
          <div>${body}</div>
          <div class="actions">
            <button class="btn ghost" data-x="no">取消</button>
            <button class="btn ${danger ? 'danger' : 'primary'}" data-x="yes">${esc(confirmText)}</button>
          </div>
        </div>
      </div>`;
    root.onclick = (e) => {
      const x = e.target.dataset.x;
      if (x || e.target.classList.contains('modal-back')) {
        root.innerHTML = '';
        resolve(x === 'yes');
      }
    };
  });
}

// ---------------------------------------------------------------- sidebar
async function refreshServers() {
  try {
    state.servers = await api('/servers');
    if (!state.serverId && state.servers.length) state.serverId = state.servers[0].id;
    renderSidebar();
    renderTopbar();
    updatePendingUI();
    if (state.tab === 'overview') renderView();
  } catch (e) { toast('加载服务器列表失败，' + e.message, 'err'); }
}

function currentServer() {
  return state.servers.find((s) => s.id === state.serverId);
}

function renderSidebar() {
  $('#server-list').innerHTML = state.servers.map((s) => {
    const on = s.container.status === 'running' && s.info;
    return `
      <div class="srv-item ${s.id === state.serverId ? 'active' : ''}" data-id="${s.id}">
        <span class="dot ${on ? 'on' : s.container.status === 'running' ? '' : 'off'}"></span>
        <div>
          <div>${esc(s.name)}</div>
          <div class="meta">${on ? `${s.metrics?.currentplayernum ?? '?'}/${s.metrics?.maxplayernum ?? '?'} 人在线` : s.container.status === 'missing' ? '尚未启动' : displayLabel(s.container.status)}${s.update && s.update.available ? ' · <span class="warn-text">⬆ 有更新</span>' : ''}</div>
        </div>
      </div>`;
  }).join('');
  $('#server-list').insertAdjacentHTML('beforeend',
    '<button class="btn ghost small" id="add-server" style="width:100%;margin-top:6px">＋ 添加服务器</button>');
  $$('.srv-item').forEach((el) => el.onclick = () => selectServer(el.dataset.id));
  $('#add-server').onclick = addServerWizard;
}

function addServerWizard() {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-back"><div class="modal">
      <h3>新建幻兽帕鲁服务器</h3>
      <p class="muted" style="font-size:.78rem;margin-bottom:12px">
        创建 Docker Compose 项目并将服务器添加到面板。<b>创建后不会立即启动</b>。你可以先在“设置”中调整世界参数，再点击 <b>启动服务器</b>。
      </p>
      <div class="deploy-cols">
        <div>
          <div class="field"><label>服务器 ID（简短的小写标识）</label><input type="text" id="ns-id" placeholder="例如 events"></div>
          <div class="field"><label>显示名称</label><input type="text" id="ns-name" placeholder="活动服"></div>
          <div class="field"><label>服务器类型</label>
            <select id="ns-flavor">
              <option value="native">原生 Linux（thijsvanloef 镜像，仅支持 pak 模组）</option>
              <option value="wine">Windows 版（通过 Wine 运行，支持全部模组类型）</option>
            </select></div>
          <div class="field"><label>游戏端口（UDP）</label><input type="text" id="ns-gameport" value=""></div>
          <div class="field"><label>REST API 端口（TCP，仅限局域网）</label><input type="text" id="ns-restport" value=""></div>
        </div>
        <div>
          <div class="field"><label>游戏内服务器名称</label><input type="text" id="ns-sname"></div>
          <div class="field"><label>服务器简介</label><input type="text" id="ns-sdesc"></div>
          <div class="field"><label>加入密码（留空即可免密加入）</label><input type="text" id="ns-spass"></div>
          <div class="field"><label>管理员密码（必填，至少 8 个字符）</label><input type="text" id="ns-apass"></div>
          <div class="field"><label>最大玩家数</label><input type="text" id="ns-players" value="16"></div>
          <div class="field"><label><input type="checkbox" id="ns-community"> 在社区服务器列表中公开</label></div>
        </div>
      </div>
      <div class="actions">
        <button class="btn ghost" id="ns-cancel">取消</button>
        <button class="btn primary" id="ns-create">创建服务器</button>
      </div>
    </div></div>`;
  // suggest free ports
  const used = state.servers.flatMap((s) => [s.gamePort, s.restPort]).filter(Boolean).concat([8211, 8212, 8311, 8312, 8220]);
  let gp = 8411; while (used.includes(gp)) gp += 100;
  $('#ns-gameport').value = gp;
  $('#ns-restport').value = gp + 1;
  $('#ns-cancel').onclick = () => { root.innerHTML = ''; };
  $('#ns-create').onclick = async () => {
    const body = {
      id: $('#ns-id').value.trim(), name: $('#ns-name').value.trim(),
      flavor: $('#ns-flavor').value,
      gamePort: $('#ns-gameport').value, restPort: $('#ns-restport').value,
      serverName: $('#ns-sname').value.trim() || $('#ns-name').value.trim(),
      serverDescription: $('#ns-sdesc').value.trim(),
      serverPassword: $('#ns-spass').value, adminPassword: $('#ns-apass').value,
      players: $('#ns-players').value, community: $('#ns-community').checked,
    };
    $('#ns-create').disabled = true;
    try {
      const entry = await api('/servers', { method: 'POST', body });
      root.innerHTML = '';
      toast(`服务器“${entry.id}”已创建，请先配置再启动`, 'ok');
      await refreshServers();
      selectServer(entry.id);
    } catch (e) { $('#ns-create').disabled = false; toast(e.message, 'err'); }
  };
}

function selectServer(id) {
  document.body.classList.remove('sidebar-open');
  $('#menu-btn')?.setAttribute('aria-expanded', 'false');
  if (state.serverId !== id) {
    state.serverId = id;
    state.settings = null;
    state.pending = {};
    state.job = null;
    updatePendingUI();
  }
  renderSidebar();
  renderTopbar();
  renderView();
}

function renderTopbar() {
  const s = currentServer();
  if (!s) return;
  $('#srv-title').textContent = s.name;
  const on = s.container.status === 'running';
  const api_ = s.info;
  $('#srv-badges').innerHTML = `
    <span class="badge ${on ? 'ok' : 'err'}">${on ? '● 运行中' : '○ ' + displayLabel(s.container.status)}</span>
    ${s.paused ? '<span class="badge warn">⏸ 已自动暂停</span>' : `<span class="badge ${api_ ? 'ok' : 'err'}">REST ${api_ ? '已连接' : '无法连接'}</span>`}
    ${api_ ? `<span class="badge">版本 <b>${esc(api_.version)}</b></span>` : ''}
    ${s.update && s.update.available ? `<span class="badge warn" title="已安装版本 ${esc(s.update.current)}，Steam 最新版本 ${esc(s.update.latest)}。可等待自动更新，也可重启服务器立即更新。">⬆ 待更新</span>` : ''}
    ${s.modsSafeMode ? `<span class="badge err" title="游戏更新后，服务器加载模组时启动失败，已自动切换到原版。模组已暂存，文件仍保留。等模组适配当前游戏版本后，可在“模组”中恢复。">🛡 安全模式 · 模组已停用</span>` : ''}
    ${s.metrics ? `<span class="badge">FPS <b>${s.metrics.serverfps}</b></span>
    <span class="badge">运行时长 <b>${fmtUptime(s.metrics.uptime)}</b></span>
    <span class="badge">游戏天数 <b>${s.metrics.days}</b></span>` : ''}`;
}

// ---------------------------------------------------------------- tabs
$$('#tabs .tab').forEach((b) => b.onclick = () => {
  state.tab = b.dataset.tab;
  $$('#tabs .tab').forEach((x) => x.classList.toggle('active', x === b));
  renderView();
});

function renderView() {
  const v = $('#view');
  const s = currentServer();
  if (!s) { v.innerHTML = '<p class="muted">尚未配置服务器。</p>'; return; }
  ({ overview: renderOverview, settings: renderSettings, announce: renderAnnounce, deploy: renderDeploy, mods: renderMods, backups: renderBackups, logs: renderLogs }[state.tab])(v, s);
}

// ---------------------------------------------------------------- overview
async function renderOverview(v, s) {
  if (s.container.status === 'missing' || s.container.status === 'exited') {
    const fresh = s.container.status === 'missing';
    v.innerHTML = `
      <div class="card" style="text-align:center;padding:40px">
        <h3 style="margin-bottom:10px">${fresh ? '🚀 此服务器尚未启动' : '⏹ 服务器已停止'}</h3>
        <p class="muted" style="margin-bottom:18px;font-size:.85rem">
          ${fresh
            ? '配置保存在 Compose 文件中。首次启动前，可先在 <b>设置</b> 中调整所有参数。首次启动会下载约 6 GB 的游戏服务端文件，可能需要几分钟。'
            : '服务器容器已创建，当前未运行。'}
        </p>
        <button class="btn primary" id="launch-server">${fresh ? '🚀 启动服务器' : '▶ 启动服务器'}</button>
        ${s.provisioned && fresh ? '<button class="btn ghost small" id="unregister-server" style="margin-left:10px">从面板移除</button>' : ''}
      </div>`;
    $('#launch-server').onclick = async () => {
      const btn = $('#launch-server');
      btn.disabled = true; btn.textContent = '正在启动…';
      try {
        const r = await api(`/servers/${s.id}/start`, { method: 'POST', body: {} });
        toast(r.note || '正在启动…', 'ok');
        setTimeout(refreshServers, 4000);
      } catch (e) { btn.disabled = false; toast('启动失败，' + e.message, 'err'); }
    };
    const unreg = $('#unregister-server');
    if (unreg) unreg.onclick = async () => {
      const ok = await confirmModal({
        title: `确认从面板移除“${s.name}”？`,
        body: '<p>只从面板移除该服务器，磁盘上的项目文件和数据卷都会保留。</p>',
        confirmText: '从面板移除', danger: true,
      });
      if (!ok) return;
      try {
        await api(`/servers/${s.id}`, { method: 'DELETE' });
        toast('已从面板移除服务器', 'ok');
        state.serverId = null;
        await refreshServers();
        renderView();
      } catch (e) { toast(e.message, 'err'); }
    };
    return;
  }
  const m = s.metrics;
  v.innerHTML = `
    <div class="srv-actions">
      <button class="btn" id="restart-server">⟳ 重启</button>
      <button class="btn danger" id="stop-server">⏹ 停服</button>
    </div>
    <div class="stat-grid">
      <div class="stat"><div class="v">${m ? `${m.currentplayernum}/${m.maxplayernum}` : '—'}</div><div class="l">在线人数</div></div>
      <div class="stat"><div class="v">${m ? m.serverfps : '—'}</div><div class="l">服务器帧率</div></div>
      <div class="stat"><div class="v">${m ? m.days : '—'}</div><div class="l">游戏天数</div></div>
      <div class="stat"><div class="v">${m ? fmtUptime(m.uptime) : '—'}</div><div class="l">运行时长</div></div>
      <div class="stat"><div class="v">${m ? m.basecampnum ?? '—' : '—'}</div><div class="l">据点数</div></div>
      <div class="stat"><div class="v">${m ? Math.round(m.serverframetime * 10) / 10 + 'ms' : '—'}</div><div class="l">每帧耗时</div></div>
    </div>
    <div class="card">
      <h3>在线玩家</h3>
      <div id="players-box"><span class="muted">正在加载…</span></div>
    </div>
    <div class="card">
      <h3>服务器信息</h3>
      <table>
        <tr><td class="muted">名称</td><td>${s.info ? esc(s.info.servername) : '—'}</td></tr>
        <tr><td class="muted">服务器简介</td><td>${s.info ? esc(s.info.description) : '—'}</td></tr>
        <tr><td class="muted">容器</td><td class="mono">${displayLabel(s.container.status)} / 健康状态 ${displayLabel(s.container.health)}</td></tr>
        <tr><td class="muted">REST API</td><td class="mono">${esc(s.apiUrl)}</td></tr>
      </table>
    </div>`;
  const online = m ? m.currentplayernum : 0;
  $('#stop-server').onclick = async () => {
    const ok = await confirmModal({
      title: `确认停止“${s.name}”？`,
      body: `<p>系统会先保存世界，再停止容器。${online ? ` <b>${online} 名在线玩家</b> 将断开连接。` : ''}</p>`,
      confirmText: '停止服务器', danger: true,
    });
    if (!ok) return;
    const btn = $('#stop-server');
    btn.disabled = true; btn.textContent = '正在停服…';
    try {
      await api(`/servers/${s.id}/stop`, { method: 'POST', body: {} });
      toast('服务器已停止', 'ok');
      await refreshServers();
      renderView();
    } catch (e) { btn.disabled = false; btn.textContent = '⏹ 停服'; toast('停服失败，' + e.message, 'err'); }
  };
  $('#restart-server').onclick = async () => {
    const ok = await confirmModal({
      title: `确认重启“${s.name}”？`,
      body: `<p>系统会先保存世界，再重启服务器。${online ? ` <b>${online} 名在线玩家</b> 将断开连接。` : ''}</p>
             <p class="muted" style="font-size:.78rem;margin-top:8px">如需在游戏中发送重启倒计时公告，请前往“部署”。</p>`,
      confirmText: '重启',
    });
    if (!ok) return;
    const btn = $('#restart-server');
    btn.disabled = true; btn.textContent = '正在重启…';
    try {
      await api(`/servers/${s.id}/restart`, { method: 'POST', body: {} });
      toast('服务器正在重启…', 'ok');
      setTimeout(refreshServers, 5000);
    } catch (e) { btn.disabled = false; btn.textContent = '⟳ 重启'; toast('重启失败，' + e.message, 'err'); }
  };
  try {
    const p = await api(`/servers/${s.id}/players`);
    const players = p.players || [];
    $('#players-box').innerHTML = players.length
      ? `<table><tr><th>名称</th><th>账号</th><th>等级</th><th>平台</th><th>延迟</th><th></th></tr>
         ${players.map((pl) => `<tr>
            <td>${esc(pl.name)}</td><td class="mono">${esc(pl.accountName || '')}</td>
            <td>${pl.level ?? ''}</td>
            <td>${esc((pl.userId || '').split('_')[0])}</td>
            <td>${pl.ping ? Math.round(pl.ping) + 'ms' : ''}</td>
            <td>
              <button class="btn small ghost" data-mod-action="kick" data-uid="${esc(pl.userId)}" data-name="${esc(pl.name)}">踢出</button>
              <button class="btn small danger" data-mod-action="ban" data-uid="${esc(pl.userId)}" data-name="${esc(pl.name)}">封禁</button>
            </td>
          </tr>`).join('')}</table>`
      : '<span class="muted">暂无玩家在线。</span>';
    $$('#players-box [data-mod-action]').forEach((btn) => btn.onclick = async () => {
      const { modAction, uid, name } = btn.dataset;
      const ok = await confirmModal({
        title: `${modAction === 'kick' ? '踢出' : '封禁'} ${name}？`,
        body: `<p class="mono muted">${esc(uid)}</p>${modAction === 'ban' ? '<p>封禁将持续生效，直到通过 REST 或 RCON 解封。</p>' : ''}`,
        confirmText: modAction === 'kick' ? '踢出' : '封禁', danger: true,
      });
      if (!ok) return;
      try {
        await api(`/servers/${s.id}/players/${modAction}`, { method: 'POST', body: { userId: uid, message: `你已被管理员${modAction === 'kick' ? '踢出服务器' : '封禁'}。` } });
        toast(`${name} 已被${modAction === 'kick' ? '踢出' : '封禁'}`, 'ok');
        renderView();
      } catch (e) { toast(`${modAction === 'kick' ? '踢出' : '封禁'}失败，` + e.message, 'err'); }
    });
  } catch {
    $('#players-box').innerHTML = '<span class="muted">无法获取玩家列表，服务器可能已离线或暂停。</span>';
  }
}

// ---------------------------------------------------------------- settings
async function loadSettings(s) {
  state.settings = await api(`/servers/${s.id}/settings`);
}

async function renderSettings(v, s) {
  v.innerHTML = '<p class="muted">正在加载设置…</p>';
  try { if (!state.settings) await loadSettings(s); }
  catch (e) { v.innerHTML = `<p class="muted">加载设置失败，${esc(e.message)}</p>`; return; }
  const data = state.settings;

  const settingsByEnv = new Map(data.settings.map((item) => [item.env, item]));
  const driftHtml = data.drift && data.drift.length ? `
    <div class="drift-banner">
      ⚠️ <b>配置不一致</b> 以下参数的运行值与 Compose 文件中的配置不同
      ${data.drift.map((d) => `<span class="mono">${esc(d.env)}</span> （运行值 <b>${displaySetting(settingsByEnv.get(d.env), d.running)}</b>，文件值 ${displaySetting(settingsByEnv.get(d.env), d.compose)}）`).join(', ')}。按 Compose 文件部署会修改上述运行值。
      <button class="btn small" id="adopt-drift">使用运行值更新 Compose</button>
    </div>` : '';

  const warnHtml = (data.warnings || []).map((w) => `<div class="drift-banner">⚠️ ${esc(w)}</div>`).join('');

  v.innerHTML = `
    ${warnHtml}
    ${driftHtml}
    <div class="settings-toolbar">
      <input type="search" id="set-search" placeholder="搜索设置名称、环境变量或说明…">
      <button class="chip active" data-cat="*">全部</button>
      ${data.categories.map((c) => `<button class="chip" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div id="settings-list"></div>`;

  let filter = { q: '', cat: '*' };
  const renderList = () => {
    const q = filter.q.toLowerCase();
    const groups = {};
    for (const set of data.settings) {
      if (filter.cat !== '*' && set.category !== filter.cat) continue;
      if (q && !((set.label || '').toLowerCase().includes(q) || set.env.toLowerCase().includes(q) || (set.iniKey || '').toLowerCase().includes(q) || (set.description || '').toLowerCase().includes(q))) continue;
      (groups[set.category] ??= []).push(set);
    }
    $('#settings-list').innerHTML = Object.entries(groups).map(([cat, sets]) => `
      <div class="cat-block">
        <div class="cat-head">${esc(cat)}</div>
        ${sets.map(settingRow).join('')}
      </div>`).join('') || '<p class="muted">没有匹配的设置。</p>';
    bindSettingRows();
  };

  $('#set-search').oninput = (e) => { filter.q = e.target.value; renderList(); };
  $$('.chip', v).forEach((c) => c.onclick = () => {
    filter.cat = c.dataset.cat;
    $$('.chip', v).forEach((x) => x.classList.toggle('active', x === c));
    renderList();
  });
  const adopt = $('#adopt-drift');
  if (adopt) adopt.onclick = () => {
    for (const d of state.settings.drift) state.pending[d.env] = d.running;
    updatePendingUI();
    renderView();
    toast(`${state.settings.drift.length} 项运行值已暂存，请在“部署”中确认`, 'ok');
  };
  renderList();
}

function displayVal(set) {
  if (set.env in state.pending) return state.pending[set.env] === null ? set.default : state.pending[set.env];
  return set.effective;
}

function settingRow(set) {
  const val = displayVal(set);
  const changed = set.env in state.pending;
  const isPinned = set.pinned !== undefined;
  let ctrl = '';
  if (set.type === 'boolean') {
    ctrl = `<label class="toggle"><input type="checkbox" data-env="${set.env}" ${val === true || val === 'true' ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label>`;
  } else if (set.type === 'enum') {
    ctrl = `<select data-env="${set.env}">${set.enum.map((o) => `<option value="${esc(o)}" ${String(val) === o ? 'selected' : ''}>${displaySetting(set, o)}</option>`).join('')}</select>`;
  } else if (set.type === 'integer' || set.type === 'number') {
    const hasRange = set.min !== undefined && set.max !== undefined;
    ctrl = `
      ${hasRange ? `<input type="range" data-env="${set.env}" min="${set.min}" max="${set.max}" step="${set.step ?? 1}" value="${val}">` : ''}
      <input type="number" data-env="${set.env}" value="${val}" ${set.min !== undefined ? `min="${set.min}"` : ''} ${set.max !== undefined ? `max="${set.max}"` : ''} step="${set.step ?? 'any'}">
      ${hasRange ? `<span class="range-hint">${set.min}–${set.max}</span>` : ''}`;
  } else {
    ctrl = `<input type="text" data-env="${set.env}" value="${esc(val ?? '')}" ${set.sensitive ? 'placeholder="（已隐藏）"' : ''}>`;
  }
  return `
    <div class="setting ${changed ? 'changed' : ''} ${isPinned ? 'pinned-row' : ''}" data-row="${set.env}">
      <div class="info">
        <span class="name">${esc(set.label || set.iniKey || set.env)}</span><span class="env-name">${esc(set.env)}</span>
        <div class="desc">${esc(set.description || '')}</div>
        <div class="flags">
          <span class="flag">默认值 ${displaySetting(set, set.default)}</span>
          ${isPinned ? '<span class="flag pinned">已写入 Compose</span>' : ''}
          ${set.drift ? `<span class="flag drift">运行值 ${set.running === undefined ? '默认值' : displaySetting(set, set.running)}</span>` : ''}
          ${changed ? '<span class="flag drift">待变更</span>' : ''}
        </div>
      </div>
      <div class="ctrl">${ctrl}
        <button class="reset-btn" title="恢复镜像默认值" data-reset="${set.env}">↺</button>
      </div>
    </div>`;
}

function bindSettingRows() {
  $$('#settings-list [data-env]').forEach((el) => {
    const env = el.dataset.env;
    const set = state.settings.settings.find((x) => x.env === env);
    const handler = () => {
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else value = el.value;
      // sync twin range/number inputs
      $$(`#settings-list [data-env="${env}"]`).forEach((twin) => {
        if (twin !== el && twin.type !== 'checkbox') twin.value = el.value;
      });
      if (set.type === 'integer' || set.type === 'number') {
        const n = Number(value);
        const bad = !Number.isFinite(n) || (set.min !== undefined && n < set.min) || (set.max !== undefined && n > set.max);
        el.classList.toggle('invalid', bad);
        if (bad) return;
        value = n;
      }
      const effective = set.effective;
      if (String(value) === String(effective)) delete state.pending[env];
      else state.pending[env] = value;
      const row = $(`[data-row="${env}"]`);
      row.classList.toggle('changed', env in state.pending);
      updatePendingUI();
    };
    el.addEventListener(el.type === 'range' ? 'input' : 'change', handler);
    if (el.type === 'range') el.addEventListener('change', handler);
  });
  $$('#settings-list [data-reset]').forEach((btn) => btn.onclick = () => {
    const env = btn.dataset.reset;
    const set = state.settings.settings.find((x) => x.env === env);
    if (set.pinned !== undefined) state.pending[env] = null; // remove from compose -> default
    else delete state.pending[env];
    updatePendingUI();
    renderView();
  });
}

function updatePendingUI() {
  const n = Object.keys(state.pending).length;
  const m = currentServer()?.pendingModChanges || 0;
  const total = n + m;
  const pill = $('#pending-pill');
  pill.textContent = total;
  pill.classList.toggle('hidden', total === 0);
  let bar = $('#pending-bar');
  if (total === 0) { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'pending-bar';
    document.body.appendChild(bar);
  }
  const parts = [];
  if (n) parts.push(`<b>${n}</b> 项设置变更`);
  if (m) parts.push(`<b>${m}</b> 项模组变更`);
  bar.innerHTML = `
    <div class="grow">${parts.join(' + ')} 等待服务器重启</div>
    ${n ? '<button class="btn ghost" id="discard-pending">放弃设置更改</button>' : ''}
    <button class="btn primary" id="review-pending">检查并部署</button>`;
  const d = $('#discard-pending');
  if (d) d.onclick = () => { state.pending = {}; updatePendingUI(); renderView(); };
  $('#review-pending').onclick = () => { state.tab = 'deploy'; $$('#tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'deploy')); renderView(); };
}

// ---------------------------------------------------------------- announce
async function renderAnnounce(v, s) {
  v.innerHTML = `
    <div class="card">
      <h3>发送公告</h3>
      <textarea id="ann-text" placeholder="输入要在游戏内向所有玩家显示的消息…"></textarea>
      <div class="canned-list" id="ann-canned"></div>
      <button class="btn primary" id="ann-send">📢 发送公告</button>
      <button class="btn ghost small" id="ann-edit-canned">编辑常用消息</button>
    </div>
    <div class="card">
      <h3>发送记录</h3>
      <div id="ann-history" class="muted">正在加载…</div>
    </div>`;
  $('#ann-canned').innerHTML = state.canned.announcements.map((m, i) =>
    `<button class="canned" data-i="${i}">${esc(m)}</button>`).join('') || '<span class="muted">暂无常用消息。</span>';
  $$('#ann-canned .canned').forEach((b) => b.onclick = () => { $('#ann-text').value = state.canned.announcements[b.dataset.i]; });
  $('#ann-send').onclick = async () => {
    const message = $('#ann-text').value.trim();
    if (!message) return toast('请先输入消息', 'err');
    try {
      await api(`/servers/${s.id}/announce`, { method: 'POST', body: { message } });
      toast('公告已发送', 'ok');
      $('#ann-text').value = '';
      loadAnnHistory(s);
    } catch (e) { toast('发送失败，' + e.message, 'err'); }
  };
  $('#ann-edit-canned').onclick = editCannedModal;
  loadAnnHistory(s);
}

async function loadAnnHistory(s) {
  try {
    const h = await api(`/servers/${s.id}/announcements`);
    $('#ann-history').innerHTML = h.length
      ? h.map((x) => `<div class="history-item"><div class="ts">${new Date(x.ts).toLocaleString()}</div>${esc(x.message)}</div>`).join('')
      : '尚未发送公告。';
  } catch { /* view switched */ }
}

function editCannedModal() {
  const c = state.canned;
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-back">
      <div class="modal">
        <h3>常用消息</h3>
        <p class="muted" style="margin-bottom:10px">每行一条消息。重启公告中的 <span class="mono">{time}</span> 会替换为剩余时间。</p>
        <div class="field"><label>公告</label><textarea id="cm-a">${esc(c.announcements.join('\n'))}</textarea></div>
        <div class="field"><label>重启倒计时</label><textarea id="cm-r">${esc(c.rebootCountdown.join('\n'))}</textarea></div>
        <div class="field"><label>重启完成</label><textarea id="cm-c">${esc(c.rebootComplete.join('\n'))}</textarea></div>
        <div class="actions">
          <button class="btn ghost" id="cm-cancel">取消</button>
          <button class="btn primary" id="cm-save">保存</button>
        </div>
      </div>
    </div>`;
  const close = () => { root.innerHTML = ''; };
  $('#cm-cancel').onclick = close;
  root.firstElementChild.onclick = (e) => { if (e.target.classList.contains('modal-back')) close(); };
  $('#cm-save').onclick = async () => {
    const lines = (id) => $(id).value.split('\n').map((x) => x.trim()).filter(Boolean);
    const next = { announcements: lines('#cm-a'), rebootCountdown: lines('#cm-r'), rebootComplete: lines('#cm-c') };
    try {
      await api('/canned-messages', { method: 'PUT', body: next });
      state.canned = next;
      close();
      toast('常用消息已保存', 'ok');
      renderView();
    } catch (e) { toast('保存失败，' + e.message, 'err'); }
  };
}

// ---------------------------------------------------------------- deploy
function renderDeploy(v, s) {
  const pend = Object.entries(state.pending);
  const sets = state.settings?.settings || [];
  const findSet = (env) => sets.find((x) => x.env === env);
  const running = s.container.status === 'running';
  const fresh = s.container.status === 'missing';
  const optionsCard = running ? `
        <div class="card">
          <h3>重启选项</h3>
          <div class="field">
            <label>重启倒计时</label>
            <select id="dp-countdown">
              <option value="0">立即重启，不倒计时</option>
              <option value="30">30 秒</option>
              <option value="60" selected>1 分钟</option>
              <option value="120">2 分钟</option>
              <option value="300">5 分钟</option>
              <option value="600">10 分钟</option>
            </select>
          </div>
          <div class="field">
            <label>倒计时公告（<span class="mono">{time}</span> 表示剩余时间）</label>
            <select id="dp-msg-canned">${state.canned.rebootCountdown.map((m) => `<option>${esc(m)}</option>`).join('')}<option value="__custom">自定义…</option></select>
            <input type="text" id="dp-msg" class="hidden" style="margin-top:8px" placeholder="自定义倒计时消息">
          </div>
          <div class="field">
            <label>完成公告（恢复在线后发送）</label>
            <select id="dp-done-msg"><option value="">— 不发送 —</option>${state.canned.rebootComplete.map((m) => `<option>${esc(m)}</option>`).join('')}</select>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn primary" id="dp-go">🚀 ${pend.length ? '应用设置并重启' : '发送公告并重启'}</button>
            ${pend.length ? '<button class="btn" id="dp-write-only">仅写入 Compose（不重启）</button>' : ''}
          </div>
          <p class="muted" style="margin-top:10px;font-size:.78rem">
            发送倒计时公告 → 保存世界 → 更新 Compose → 重建容器 → 等待上线 → 核对运行设置。
          </p>
        </div>` : `
        <div class="card">
          <h3>${fresh ? '首次启动选项' : '启动选项'}</h3>
          <p class="muted" style="margin-bottom:14px;font-size:.85rem">
            服务器当前 ${fresh ? '尚未启动' : '已停止'}，无需倒计时或公告。
            ${pend.length ? '将先把待应用的设置写入 Compose 文件。' : ''}
          </p>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn primary" id="dp-go">${pend.length ? '🚀 保存设置并启动服务器' : fresh ? '🚀 启动服务器' : '▶ 启动服务器'}</button>
            ${pend.length ? '<button class="btn" id="dp-write-only">仅保存配置（不启动）</button>' : ''}
          </div>
          <p class="muted" style="margin-top:10px;font-size:.78rem">
            更新 Compose → 启动容器 → 等待上线 → 核对运行设置。
            ${fresh ? '首次启动会下载约 6 GB 的游戏服务端文件，可能需要几分钟。' : ''}
          </p>
        </div>`;
  v.innerHTML = `
    <div class="deploy-cols">
      <div>
        <div class="card">
          <h3>待应用的更改</h3>
          ${pend.length ? `<table>
            <tr><th>设置项</th><th>当前值</th><th>新值</th></tr>
            ${pend.map(([env, val]) => {
              const set = findSet(env) || { effective: '?', iniKey: env };
              return `<tr>
                <td>${esc(set.label || env)}</td>
                <td class="diff-val"><span class="diff-old">${displaySetting(set, set.effective)}</span></td>
                <td class="diff-val"><span class="diff-new">${val === null ? '镜像默认值（' + displaySetting(set, set.default) + '）' : displaySetting(set, val)}</span></td>
              </tr>`;
            }).join('')}</table>`
          : '<p class="muted">暂无待应用的设置更改。</p>'}
        </div>
        <div class="card">
          <h3>待重启生效的模组更改</h3>
          <div id="dp-mods-pending" class="muted">正在加载…</div>
        </div>
        ${optionsCard}
      </div>
      <div>
        <div class="card">
          <h3>部署进度</h3>
          <div id="job-box">${state.job ? '' : '<p class="muted">当前没有部署任务。</p>'}</div>
        </div>
        <div class="card">
          <h3>最近部署</h3>
          <div id="dp-history" class="muted">正在加载…</div>
        </div>
      </div>
    </div>`;

  const canned = $('#dp-msg-canned');
  if (canned) canned.onchange = (e) => $('#dp-msg').classList.toggle('hidden', e.target.value !== '__custom');

  api(`/servers/${s.id}/mods-pending`).then((changes) => {
    const el = $('#dp-mods-pending');
    if (!el) return;
    el.innerHTML = changes.length
      ? `<table><tr><th>操作</th><th>模组</th><th>类型</th><th>时间</th></tr>
        ${changes.map((c) => `<tr>
          <td>${c.action === 'install' ? '<span class="val-ok">＋ 安装</span>' : '<span class="val-bad">− 移除</span>'}</td>
          <td>${esc(c.title)}</td>
          <td>${displayLabel(c.kind || '')}</td>
          <td class="muted">${new Date(c.ts).toLocaleTimeString()}</td>
        </tr>`).join('')}</table>
        <p class="muted" style="font-size:.75rem;margin-top:8px">更改已写入磁盘，将在服务器重启后生效。</p>`
      : '没有待处理的更改，当前运行的模组与已安装的模组一致。';
  }).catch(() => {});

  $('#dp-go').onclick = async () => {
    const countdownSeconds = running ? parseInt($('#dp-countdown').value, 10) : 0;
    const sel = running ? $('#dp-msg-canned').value : '';
    const message = sel === '__custom' ? $('#dp-msg').value.trim() : sel;
    const completeMessage = running ? ($('#dp-done-msg').value || null) : null;
    const n = pend.length;
    const playerCount = currentServer()?.metrics?.currentplayernum ?? '?';
    const ok = await confirmModal({
      title: running
        ? (n ? `应用 ${n} 项更改并重启？` : '确认重启服务器？')
        : (n ? `保存 ${n} 项更改并启动服务器？` : '确认启动服务器？'),
      body: running
        ? `<p><b>${playerCount}</b> 名玩家在线。重启前
             ${countdownSeconds ? '提前 <b>' + countdownSeconds + ' 秒</b> 发送倒计时公告' : '<b>不倒计时</b>'}。重启前会保存世界。</p>`
        : `<p>${n ? '待应用的设置将写入 Compose 文件，随后服务器会按新配置启动。' : '服务器将按当前 Compose 配置启动。'}</p>`,
      confirmText: running ? (n ? '应用并重启' : '重启') : (n ? '保存并启动' : '启动'),
      danger: running,
    });
    if (!ok) return;
    try {
      const job = await api(`/servers/${s.id}/deploy`, {
        method: 'POST',
        body: { updates: state.pending, countdownSeconds, message, completeMessage, reboot: true },
      });
      state.pending = {};
      state.settings = null;
      updatePendingUI();
      watchJob(job.id, s);
    } catch (e) { toast('无法开始部署，' + e.message, 'err'); }
  };

  const writeOnly = $('#dp-write-only');
  if (writeOnly) writeOnly.onclick = async () => {
    const ok = await confirmModal({
      title: running ? '仅写入 Compose，暂不重启？' : '仅保存设置，暂不启动？',
      body: running
        ? '<p>将备份并更新 Compose 文件。运行中的服务器会在下次重启时应用新设置。</p>'
        : '<p>将备份并更新 Compose 文件。服务器保持停止状态，下次启动时应用新设置。</p>',
      confirmText: running ? '写入 Compose' : '保存配置',
    });
    if (!ok) return;
    try {
      const job = await api(`/servers/${s.id}/deploy`, { method: 'POST', body: { updates: state.pending, reboot: false } });
      state.pending = {};
      state.settings = null;
      updatePendingUI();
      watchJob(job.id, s);
    } catch (e) { toast('保存失败，' + e.message, 'err'); }
  };

  if (state.job) drawJob(state.job);
  loadDeployHistory(s);
}

async function loadDeployHistory(s) {
  try {
    const h = await api(`/servers/${s.id}/deploy-history`);
    const el = $('#dp-history');
    if (!el) return;
    el.innerHTML = h.length ? h.slice(0, 8).map((x) => `
      <div class="history-item">
        <div class="ts">${new Date(x.ts).toLocaleString()} — ${displayLabel(x.kind)}</div>
        <span class="${x.status === 'succeeded' ? 'val-ok' : 'val-bad'}">${displayLabel(x.status)}</span>
        ${x.updates?.length ? `<span class="muted"> · ${x.updates.map(esc).join(', ')}</span>` : ''}
        ${x.error ? `<div class="val-bad">${esc(x.error)}</div>` : ''}
      </div>`).join('') : '暂无部署记录。';
  } catch { /* ignore */ }
}

function watchJob(id, s) {
  clearInterval(state.jobTimer);
  const poll = async () => {
    try {
      const job = await api(`/jobs/${id}`);
      state.job = job;
      if (state.tab === 'deploy') drawJob(job);
      if (job.status !== 'running') {
        clearInterval(state.jobTimer);
        state.jobTimer = null;
        toast(job.status === 'succeeded' ? '部署完成 ✔' : '部署失败，' + (job.error || ''), job.status === 'succeeded' ? 'ok' : 'err');
        refreshServers();
        if (state.tab === 'deploy') loadDeployHistory(s);
      }
    } catch { /* transient */ }
  };
  state.jobTimer = setInterval(poll, 1500);
  poll();
}

function drawJob(job) {
  const box = $('#job-box');
  if (!box) return;
  const settingFor = (env) => state.settings?.settings.find((set) => set.env === env);
  const icon = (st) => st === 'ok' ? '<span class="val-ok">✔</span>'
    : st === 'warn' ? '<span style="color:var(--amber)">⚠</span>'
    : st === 'failed' ? '<span class="val-bad">✖</span>'
    : '<span class="spin"></span>';
  box.innerHTML = `
    <div class="muted" style="margin-bottom:8px">
      ${displayLabel(job.kind)} · 开始于 ${new Date(job.startedAt).toLocaleTimeString()} ·
      <b class="${job.status === 'succeeded' ? 'val-ok' : job.status === 'failed' ? 'val-bad' : ''}">${displayLabel(job.status)}</b>
    </div>
    ${job.steps.map((st) => `
      <div class="step">
        <div class="step-icon">${icon(st.status)}</div>
        <div><div>${esc(st.name)}</div>${st.detail ? `<div class="detail">${esc(st.detail)}</div>` : ''}</div>
      </div>`).join('')}
    ${job.validation ? `
      <h3 style="margin-top:14px">验证结果</h3>
      <table><tr><th>设置项</th><th>预期值</th><th>实际值</th><th></th></tr>
      ${job.validation.map((r) => `<tr>
        <td class="mono">${esc(settingFor(r.env)?.label || r.iniKey)}</td>
        <td class="diff-val">${displaySetting(settingFor(r.env), r.expected)}</td>
        <td class="diff-val">${displaySetting(settingFor(r.env), r.actual)}</td>
        <td>${r.ok === true ? '<span class="val-ok">✔ 一致</span>' : r.ok === false ? '<span class="val-bad">✖ 不一致</span>' : `<span class="val-na">${esc(r.note || '不适用')}</span>`}</td>
      </tr>`).join('')}</table>` : ''}`;
}

// ---------------------------------------------------------------- mods
const modState = { q: '', sort: 'trend', page: 1, compat: 'pak', hideClientOnly: true, results: null, loading: false, forServer: null };

function fmtBytes(n) {
  if (!n) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}

async function renderMods(v, s) {
  v.innerHTML = `
    ${s.modsSafeMode ? `
    <div class="card" style="border-color:#5c2626">
      <h3>🛡 安全模式 · 模组已停用</h3>
      <p class="muted" style="font-size:.8rem;margin-bottom:10px">
        游戏更新后，加载模组时启动失败。为让玩家正常连接，服务器已自动切换至
        <b>原版</b>。模组文件 <b>已暂存，仍可恢复</b>。等模组适配当前游戏版本后，可在下方重新安装最新版，再点击恢复按钮并重启。如果仍无法启动，服务器会自动回到安全模式。
      </p>
      <button class="btn primary" id="exit-safe-mode">恢复模组并退出安全模式</button>
    </div>` : ''}
    <div id="workshop-updates" hidden></div>
    <div class="drift-banner" id="mods-platform-banner">
      ℹ️ <b>Linux 服务器</b> 仅支持 <b>pak 格式</b> 的模组。幻兽帕鲁官方创意工坊模组系统（UE4SS、Lua、PalSchema 等）仅支持 Windows。安装时会检查文件，没有 pak 文件的模组将无法安装。模组加载目录为
      <span class="mono">Pal/Content/Paks/~mods</span>，重启服务器后生效。
    </div>
    <div class="card">
      <h3>🧪 在临时副本中测试模组</h3>
      <p class="muted" style="font-size:.78rem;margin-bottom:10px">
        系统会复制当前世界，创建一个 <b>临时服务器</b>，关闭进程守护并加载当前模组，检查它们能否在此游戏版本上正常启动。<b>测试不会改动正在运行的服务器</b>。测试耗时几分钟，结束后自动删除副本。建议游戏或模组更新后，先测试再恢复模组。
      </p>
      <button class="btn" id="mods-test-btn">开始测试模组</button>
      <div id="mods-test-out" class="mono" style="margin-top:10px;font-size:.72rem;white-space:pre-wrap;max-height:220px;overflow:auto;color:var(--muted)"></div>
    </div>
    <div class="card">
      <h3>模组安装账号</h3>
      <div class="deploy-cols">
        <div>
          <h4 style="font-size:.85rem;margin-bottom:8px">🎮 Steam <span id="steam-status" class="muted" style="font-weight:400"></span></h4>
          <p class="muted" style="font-size:.76rem;margin-bottom:10px">
            一键安装创意工坊模组时，游戏容器会通过 Steam 下载文件，需登录一个
            <b>已购买《幻兽帕鲁》的 Steam 账号</b> （Steam 不允许匿名下载创意工坊内容）。
            <b>推荐扫码登录</b>。点击扫码登录按钮，打开 <b>Steam 手机应用</b>
           ，点击盾牌图标或 <i>确认登录</i>，扫码并授权，无需在此输入密码。也可以使用账号密码登录。如果 Steam 令牌要求手机确认，<b>请保持此页打开并在手机上批准登录</b>。如需验证码，页面会显示输入框。登录凭据和令牌保存在本机的面板数据卷中。
          </p>
          <div id="steam-form">
            <button class="btn primary" id="steam-qr-btn" style="margin-bottom:10px">📱 用 Steam 手机应用扫码登录</button>
            <div id="steam-qr-box" class="hidden" style="margin-bottom:12px">
              <div id="steam-qr-hint" class="muted" style="font-size:.78rem;margin-bottom:8px"></div>
              <pre id="steam-qr" class="qr-pre"></pre>
            </div>
            <details>
              <summary class="muted" style="cursor:pointer;font-size:.8rem;margin-bottom:8px">或使用账号和密码登录</summary>
              <div class="field"><label>Steam 用户名</label><input type="text" id="steam-user" autocomplete="off"></div>
              <div class="field"><label>密码</label><input type="password" id="steam-pass" autocomplete="new-password" style="width:100%;background:var(--bg2);border:1px solid var(--border);border-radius:8px;color:var(--text);padding:9px 12px;outline:none"></div>
              <div class="field hidden" id="steam-guard-field"><label>Steam 令牌（Steam Guard）验证码（来自邮件或手机令牌）</label><input type="text" id="steam-guard" autocomplete="off" placeholder="例如 J2K7P"></div>
              <div style="display:flex;gap:8px;align-items:center">
                <button class="btn" id="steam-login">登录</button>
                <span id="steam-login-hint" class="muted hidden" style="font-size:.75rem">正在等待 Steam 响应，如手机应用弹出登录请求，请及时确认（最长约 1 分钟）…</span>
              </div>
            </details>
            <button class="btn ghost hidden" id="steam-logout" style="margin-top:8px">退出登录</button>
          </div>
        </div>
        <div>
          <h4 style="font-size:.85rem;margin-bottom:8px">🧩 Nexus Mods <span id="nexus-status" class="muted" style="font-weight:400"></span></h4>
          <p class="muted" style="font-size:.76rem;margin-bottom:10px">
            <b>获取个人 API 密钥</b> 登录 nexusmods.com → 点击头像 → <i>设置</i> → <i>API 密钥</i>
            （<a href="https://www.nexusmods.com/settings/api-keys" target="_blank">直接前往 ↗</a>）→ 复制 <i>个人 API 密钥（Personal API Key）</i> 并粘贴到下方。配置密钥后即可浏览 Nexus。<b>一键安装还需 Nexus Premium 会员</b>
            （API 仅向会员提供下载链接）。普通用户可用浏览器下载后手动上传安装。
          </p>
          <div class="field"><label>个人 API 密钥</label><input type="text" id="nexus-key" autocomplete="off" placeholder="粘贴密钥…"></div>
          <div style="display:flex;gap:8px">
            <button class="btn primary" id="nexus-save">验证并保存</button>
            <button class="btn ghost hidden" id="nexus-remove">移除密钥</button>
          </div>
        </div>
      </div>
    </div>
    <div class="card">
      <h3>已安装的模组</h3>
      <div id="mods-installed" class="muted">正在加载…</div>
      <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <input type="file" id="mod-upload-file" accept=".pak,.utoc,.ucas" multiple style="display:none">
        <button class="btn" id="mod-upload-btn">⬆ 上传 .pak 模组</button>
        <span class="muted" style="font-size:.75rem">手动安装时，先在浏览器下载模组，再上传 .pak 文件及配套的 .utoc、.ucas 文件。</span>
      </div>
    </div>
    <div class="card" id="nexus-browse-card">
      <h3>Nexus Mods</h3>
      <div class="settings-toolbar">
        <select id="nexus-feed" class="chip">
          <option value="trending">热门</option>
          <option value="latest">最新发布</option>
          <option value="updated">最近更新</option>
        </select>
        <a class="btn ghost small" href="https://www.nexusmods.com/games/palworld" target="_blank">打开 Nexus ↗</a>
      </div>
      <div id="nexus-results" class="muted"></div>
    </div>
    <div class="card">
      <h3>Steam 创意工坊</h3>
      <div class="settings-toolbar">
        <input type="search" id="mod-search" placeholder="搜索幻兽帕鲁创意工坊…" value="${esc(modState.q)}">
        <select id="mod-sort" class="chip">
          <option value="trend" ${modState.sort === 'trend' ? 'selected' : ''}>热门</option>
          <option value="mostrecent" ${modState.sort === 'mostrecent' ? 'selected' : ''}>最新发布</option>
          <option value="lastupdated" ${modState.sort === 'lastupdated' ? 'selected' : ''}>最近更新</option>
          <option value="subscribers" ${modState.sort === 'subscribers' ? 'selected' : ''}>订阅最多</option>
        </select>
        <button class="btn" id="mod-go">搜索</button>
      </div>
      <div class="settings-toolbar" id="compat-chips" style="margin-top:-6px">
        <button class="chip ${modState.compat === 'pak' ? 'active' : ''}" data-compat="pak">🐧 兼容 Linux（pak）</button>
        <button class="chip ${modState.compat === 'unknown' ? 'active' : ''}" data-compat="unknown">❔ 未标注（安装时检查）</button>
        <button class="chip ${modState.compat === 'windows' ? 'active' : ''}" data-compat="windows">🪟 仅 Windows</button>
        <button class="chip ${modState.compat === 'all' ? 'active' : ''}" data-compat="all">全部</button>
        <button class="chip ${modState.hideClientOnly ? 'active' : ''}" id="chip-hide-client" title="隐藏只能在玩家电脑运行的界面模组，如 HUD、透视和小地图。筛选仅供参考，安装时仍会检查 Info.json。">🖥 隐藏纯客户端模组</button>
        <span class="muted" id="compat-counts" style="font-size:.72rem"></span>
      </div>
      <div id="mods-creds-note"></div>
      <div id="mods-results" class="muted">正在加载…</div>
      <div class="pager">
        <button class="btn small" id="mod-prev">← 上一页</button>
        <span class="muted" id="mod-page">第 ${modState.page} 页</span>
        <button class="btn small" id="mod-next">下一页 →</button>
      </div>
    </div>`;

  const doSearch = async (page = 1) => {
    modState.page = page;
    modState.q = $('#mod-search').value.trim();
    modState.sort = $('#mod-sort').value;
    $('#mods-results').innerHTML = '<span class="muted">正在搜索创意工坊…</span>';
    $('#mod-page').textContent = `第 ${page} 页`;
    try {
      modState.results = await api(`/mods/search?q=${encodeURIComponent(modState.q)}&sort=${modState.sort}&page=${page}&compat=${modState.compat}&hideClientOnly=${modState.hideClientOnly ? 1 : 0}`);
      const c = modState.results.counts;
      const cc = $('#compat-counts');
      if (cc && c) cc.textContent = `本页 ${c.pak} pak · ${c.unknown} 个未标注 · ${c.windows} 个仅限 Windows${c.clientOnly ? ` · ${c.clientOnly} 个仅限客户端${modState.hideClientOnly ? '（已隐藏）' : ''}` : ''}`;
      drawModResults(s);
    } catch (e) { $('#mods-results').innerHTML = `<span class="val-bad">搜索创意工坊失败，${esc(e.message)}</span>`; }
  };
  $$('#compat-chips [data-compat]').forEach((ch) => ch.onclick = () => {
    modState.compat = ch.dataset.compat;
    $$('#compat-chips [data-compat]').forEach((x) => x.classList.toggle('active', x === ch));
    doSearch(1);
  });
  $('#chip-hide-client').onclick = () => {
    modState.hideClientOnly = !modState.hideClientOnly;
    $('#chip-hide-client').classList.toggle('active', modState.hideClientOnly);
    doSearch(modState.page);
  };
  $('#mod-go').onclick = () => doSearch(1);
  $('#mod-search').onkeydown = (e) => { if (e.key === 'Enter') doSearch(1); };
  $('#mod-sort').onchange = () => doSearch(1);
  $('#mod-prev').onclick = () => modState.page > 1 && doSearch(modState.page - 1);
  $('#mod-next').onclick = () => doSearch(modState.page + 1);

  $('#mod-upload-btn').onclick = () => $('#mod-upload-file').click();
  $('#mod-upload-file').onchange = async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    const modName = files.length > 1 ? files[0].name.replace(/\.(pak|utoc|ucas)$/i, '') : null;
    for (const f of files) {
      toast(`正在上传 ${f.name}…`);
      try {
        const res = await fetch(`/api/servers/${s.id}/mods/upload?filename=${encodeURIComponent(f.name)}${modName ? '&modName=' + encodeURIComponent(modName) : ''}`, {
          method: 'POST', body: f,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.status);
        toast(`${f.name} 已安装，请检查并部署以生效`, 'ok');
      } catch (err) { toast(`上传失败，${err.message}`, 'err'); }
    }
    loadInstalledMods(s);
  };

  // ---- account forms ----
  const refreshAccounts = async () => {
    try {
      const acc = await api(`/servers/${s.id}/accounts`);
      state.accounts = acc;
      const st = $('#steam-status');
      if (st) st.innerHTML = acc.steam
        ? `— <span class="val-ok">已登录 <b>${esc(acc.steam.username)}</b> ✔</span>`
        : '— <span class="muted">未登录</span>';
      $('#steam-logout')?.classList.toggle('hidden', !acc.steam);
      if (acc.steam && $('#steam-user') && !$('#steam-user').value) $('#steam-user').value = acc.steam.username;
      const nx = $('#nexus-status');
      if (nx) nx.innerHTML = acc.nexus
        ? `— <span class="val-ok">密钥有效，账号 <b>${esc(acc.nexus.name || '?')}</b>${acc.nexus.premium ? ' （Premium 会员 ✔）' : ' （普通账号，一键安装需要会员）'}</span>`
        : '— <span class="muted">未配置密钥</span>';
      $('#nexus-remove')?.classList.toggle('hidden', !acc.nexus);
      $('#nexus-browse-card')?.classList.toggle('hidden', !acc.nexus);
      if (acc.nexus) loadNexus(s);
    } catch { /* tab switched */ }
  };

  // --- QR sign-in flow ---
  let qrPoll = null;
  $('#steam-qr-btn').onclick = async () => {
    clearInterval(qrPoll);
    const btn = $('#steam-qr-btn');
    btn.disabled = true;
    $('#steam-qr-box').classList.remove('hidden');
    $('#steam-qr').textContent = '';
    $('#steam-qr-hint').textContent = '正在生成二维码…';
    try {
      const { id } = await api(`/servers/${s.id}/accounts/steam/qr`, { method: 'POST', body: {} });
      qrPoll = setInterval(async () => {
        try {
          const st = await api(`/servers/${s.id}/accounts/steam/qr/${id}`);
          if (st.qr && !$('#steam-qr').textContent) $('#steam-qr').textContent = st.qr;
          if (st.status === 'waiting') $('#steam-qr-hint').innerHTML = '<b>请使用 Steam 手机应用扫码</b> （盾牌图标 → 扫描二维码）并确认登录。正在等待…';
          if (st.status === 'success') {
            clearInterval(qrPoll); btn.disabled = false;
            $('#steam-qr-box').classList.add('hidden');
            toast(`已登录 Steam，账号 ${st.username} ✔`, 'ok');
            refreshAccounts(); loadInstalledMods(s);
          } else if (st.status === 'failed' || st.status === 'expired' || st.status === 'unknown') {
            clearInterval(qrPoll); btn.disabled = false;
            $('#steam-qr-hint').innerHTML = `<span class="val-bad">${esc(st.error || '会话已结束，请重试。')}</span>`;
            $('#steam-qr').textContent = '';
          }
        } catch { /* transient */ }
      }, 2000);
    } catch (e) {
      btn.disabled = false;
      $('#steam-qr-hint').innerHTML = `<span class="val-bad">${esc(e.message)}</span>`;
    }
  };

  {
    const testBtn = $('#mods-test-btn');
    const testOut = $('#mods-test-out');
    let testPoll = null;
    const renderTest = (st) => {
      if (!testOut || !st) return;
      const lines = (st.steps || []).map((x) => x.msg);
      let tail = '';
      if (!st.running && st.verdict) {
        tail = st.verdict === 'pass'
          ? '\n\n✅ 测试通过。当前模组可在此版本启动，可以恢复。'
          : st.verdict === 'error'
            ? `\n\n⚠️ 测试未完成，${st.error || '请查看上方步骤'}。`
            : '\n\n❌ 测试失败。当前模组无法在此版本启动。请保持原版或安全模式，等待模组更新。';
      }
      testOut.textContent = lines.join('\n') + tail;
      testOut.scrollTop = testOut.scrollHeight;
    };
    const stopPoll = () => { if (testPoll) { clearInterval(testPoll); testPoll = null; } if (testBtn) { testBtn.disabled = false; testBtn.textContent = '开始测试模组'; } };
    const pollTest = async () => {
      try {
        const st = await api(`/servers/${s.id}/mods/test`);
        renderTest(st);
        if (!st.running) stopPoll();
      } catch { /* transient — keep polling */ }
    };
    if (testBtn) testBtn.onclick = async () => {
      testBtn.disabled = true; testBtn.textContent = '正在测试，可能需要几分钟…';
      if (testOut) testOut.textContent = '正在启动…';
      try {
        await api(`/servers/${s.id}/mods/test`, { method: 'POST', body: {} });
        if (!testPoll) testPoll = setInterval(pollTest, 4000);
        pollTest();
      } catch (e) {
        toast(e.message || '无法启动测试', 'err');
        stopPoll();
      }
    };
    // resume if a test is already running (e.g. tab re-opened)
    api(`/servers/${s.id}/mods/test`).then((st) => {
      if (st && st.running) {
        if (testBtn) { testBtn.disabled = true; testBtn.textContent = '正在测试，可能需要几分钟…'; }
        renderTest(st);
        testPoll = setInterval(pollTest, 4000);
      }
    }).catch(() => {});
  }

  {
    const exitBtn = $('#exit-safe-mode');
    if (exitBtn) exitBtn.onclick = async () => {
      exitBtn.disabled = true; exitBtn.textContent = '正在恢复模组并重启…';
      try {
        await api(`/servers/${s.id}/mods/safe-mode`, { method: 'POST', body: { enabled: false } });
        toast('正在退出安全模式。模组已恢复，服务器正在重启，可能需要几分钟。', 'ok');
        setTimeout(refreshServers, 4000);
      } catch (e) {
        toast(e.message || '退出安全模式失败', 'err');
        exitBtn.disabled = false; exitBtn.textContent = '恢复模组并退出安全模式';
      }
    };
  }

  $('#steam-login').onclick = async () => {
    const username = $('#steam-user').value.trim();
    const password = $('#steam-pass').value;
    const guardCode = $('#steam-guard').value.trim() || undefined;
    if (!username || !password) return toast('请输入 Steam 用户名和密码', 'err');
    const btn = $('#steam-login');
    btn.disabled = true; btn.textContent = '正在向 Steam 验证…';
    $('#steam-login-hint').classList.remove('hidden');
    try {
      const r = await api(`/servers/${s.id}/accounts/steam`, { method: 'POST', body: { username, password, guardCode } });
      toast(`Steam 登录验证通过，账号 ${username}`, 'ok');
      $('#steam-pass').value = ''; $('#steam-guard').value = '';
      $('#steam-guard-field').classList.add('hidden');
      refreshAccounts(); loadInstalledMods(s);
    } catch (e) {
      if (/Steam Guard/i.test(e.message)) $('#steam-guard-field').classList.remove('hidden');
      toast(e.message, 'err');
    }
    btn.disabled = false; btn.textContent = '登录';
    $('#steam-login-hint').classList.add('hidden');
  };
  $('#steam-logout').onclick = async () => {
    await api(`/servers/${s.id}/accounts/steam`, { method: 'DELETE' });
    toast('已移除 Steam 登录凭据', 'ok');
    $('#steam-user').value = '';
    refreshAccounts(); loadInstalledMods(s);
  };
  $('#nexus-save').onclick = async () => {
    const apiKey = $('#nexus-key').value.trim();
    if (!apiKey) return toast('请先粘贴 Nexus 个人 API 密钥', 'err');
    const btn = $('#nexus-save');
    btn.disabled = true; btn.textContent = '正在验证…';
    try {
      const r = await api(`/servers/${s.id}/accounts/nexus`, { method: 'POST', body: { apiKey } });
      toast(`Nexus 密钥有效，${r.name}${r.premium ? ' （Premium 会员）' : ''}`, 'ok');
      $('#nexus-key').value = '';
      refreshAccounts();
    } catch (e) { toast(e.message, 'err'); }
    btn.disabled = false; btn.textContent = '验证并保存';
  };
  $('#nexus-remove').onclick = async () => {
    await api(`/servers/${s.id}/accounts/nexus`, { method: 'DELETE' });
    toast('已移除 Nexus 密钥', 'ok');
    refreshAccounts();
  };
  $('#nexus-feed').onchange = () => loadNexus(s);
  $('#nexus-browse-card').classList.add('hidden');

  refreshAccounts();
  if (modState.forServer !== s.id) { modState.forServer = s.id; modState.results = null; modState.compat = 'pak'; }
  await loadInstalledMods(s);
  if (modState.results) drawModResults(s); else doSearch(1);
}

async function loadNexus(s) {
  const el = $('#nexus-results');
  if (!el) return;
  el.innerHTML = '<span class="muted">正在加载 Nexus 模组列表…</span>';
  try {
    const feed = $('#nexus-feed').value;
    const data = await api(`/servers/${s.id}/nexus/browse?feed=${feed}`);
    const premium = state.accounts?.nexus?.premium;
    const items = data.items.filter((m) => !m.adult);
    el.innerHTML = items.length ? `<div class="mod-grid">
      ${items.map((m) => `
        <div class="mod-card">
          ${m.preview ? `<img src="${esc(m.preview)}" loading="lazy" alt="">` : '<img alt="">'}
          <div class="body">
            <div class="title">${esc(m.title)}</div>
            <div class="stats">
              <span>作者 ${esc(m.author || '?')}</span>
              ${m.version ? `<span>v${esc(m.version)}</span>` : ''}
              ${m.endorsements != null ? `<span>👍 ${m.endorsements}</span>` : ''}
            </div>
            <div class="actions">
              <a class="btn small ghost" href="${esc(m.url)}" target="_blank">Nexus ↗</a>
              <button class="btn small ${premium ? 'primary' : ''}" data-nexus-install="${m.id}" data-title="${esc(m.title)}"
                ${premium ? '' : 'title="一键安装需 Nexus Premium 会员，也可用浏览器下载后手动上传"'}>安装</button>
            </div>
          </div>
        </div>`).join('')}
    </div>` : '<span class="muted">此列表暂无模组。</span>';
    $$('#nexus-results [data-nexus-install]').forEach((b) => b.onclick = async () => {
      const ok = await confirmModal({
        title: `安装“${b.dataset.title}”（来自 Nexus）？`,
        body: `<p>将通过 Nexus API 把模组主文件下载到游戏容器，并将其中的 pak 文件安装到 <span class="mono">~mods</span>。重启后生效。</p>
               ${premium ? '' : '<p><b>当前 Nexus 账号没有 Premium 会员资格，无法一键安装。</b></p>'}`,
        confirmText: '安装',
      });
      if (!ok) return;
      b.disabled = true; b.textContent = '正在安装…';
      try {
        const r = await api(`/servers/${s.id}/nexus/install`, { method: 'POST', body: { id: b.dataset.nexusInstall } });
        toast(`已安装 ${(r.files || [r.installed]).join(', ')}，请检查并部署以生效`, 'ok');
        loadInstalledMods(s);
        refreshServers();
      } catch (e) { toast('安装失败，' + e.message, 'err'); }
      b.disabled = false; b.textContent = '安装';
    });
  } catch (e) { el.innerHTML = `<span class="val-bad">${esc(e.message)}</span>`; }
}

// ---------------------------------------------------------------- mod config editor
// JSON configs render as a generated form (toggles / number / text inputs,
// nested objects as sections); anything else gets a raw text editor.
function modConfigEditor(s, dir, kind, title) {
  const apiBase = `/servers/${s.id}/mods/${encodeURIComponent(dir)}`;
  const root = $('#modal-root');
  let currentFile = null, jsonMode = false;

  const isScalar = (v) => v === null || ['boolean', 'number', 'string'].includes(typeof v);
  const isPlainObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

  function formHtml(obj, path = []) {
    return Object.entries(obj).map(([k, v]) => {
      const p = esc(JSON.stringify([...path, k]));
      if (typeof v === 'boolean') return `
        <div class="setting" style="padding:8px 12px;margin-bottom:4px">
          <div class="info"><div class="name" style="font-size:.82rem">${esc(k)}</div></div>
          <div class="ctrl"><label class="toggle"><input type="checkbox" data-cfg-path="${p}" ${v ? 'checked' : ''}><span class="track"></span><span class="thumb"></span></label></div>
        </div>`;
      if (typeof v === 'number') return `
        <div class="setting" style="padding:8px 12px;margin-bottom:4px">
          <div class="info"><div class="name" style="font-size:.82rem">${esc(k)}</div></div>
          <div class="ctrl"><input type="number" step="any" data-cfg-path="${p}" value="${v}"></div>
        </div>`;
      if (typeof v === 'string' || v === null) return `
        <div class="setting" style="padding:8px 12px;margin-bottom:4px">
          <div class="info"><div class="name" style="font-size:.82rem">${esc(k)}</div></div>
          <div class="ctrl"><input type="text" data-cfg-path="${p}" value="${esc(v ?? '')}"></div>
        </div>`;
      if (isPlainObj(v)) return `
        <div class="cat-head" style="padding:10px 4px 6px">${esc([...path, k].join(' › '))}</div>
        ${formHtml(v, [...path, k])}`;
      // arrays / mixed structures: raw JSON for just this key
      return `
        <div class="setting" style="padding:8px 12px;margin-bottom:4px;align-items:flex-start;flex-direction:column">
          <div class="name" style="font-size:.82rem;margin-bottom:6px">${esc(k)} <span class="muted" style="font-size:.68rem">(JSON)</span></div>
          <textarea data-cfg-json-path="${p}" style="min-height:60px;font-family:ui-monospace,monospace;font-size:.75rem">${esc(JSON.stringify(v, null, 2))}</textarea>
        </div>`;
    }).join('');
  }

  const setDeep = (obj, path, val) => {
    let o = obj;
    for (const k of path.slice(0, -1)) o = o[k];
    o[path[path.length - 1]] = val;
  };

  async function openFile(rel) {
    currentFile = rel;
    const box = $('#cfg-editor');
    box.innerHTML = '<p class="muted">正在加载…</p>';
    try {
      const { content } = await api(`${apiBase}/config-file?kind=${kind}&path=${encodeURIComponent(rel)}`);
      let parsed = null;
      if (/\.json$/i.test(rel)) { try { parsed = JSON.parse(content); } catch { /* fall back to raw */ } }
      jsonMode = isPlainObj(parsed);
      box.innerHTML = jsonMode
        ? formHtml(parsed)
        : `<textarea id="cfg-raw" style="min-height:320px;font-family:ui-monospace,monospace;font-size:.78rem">${esc(content)}</textarea>`;
      box.dataset.original = jsonMode ? JSON.stringify(parsed) : '';
    } catch (e) { box.innerHTML = `<p class="val-bad">${esc(e.message)}</p>`; }
  }

  async function save() {
    let content;
    if (jsonMode) {
      const obj = JSON.parse($('#cfg-editor').dataset.original);
      try {
        $$('#cfg-editor [data-cfg-path]').forEach((el) => {
          const path = JSON.parse(el.dataset.cfgPath);
          setDeep(obj, path, el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value);
        });
        $$('#cfg-editor [data-cfg-json-path]').forEach((el) => {
          setDeep(obj, JSON.parse(el.dataset.cfgJsonPath), JSON.parse(el.value));
        });
      } catch (e) { toast('某个字段中的 JSON 无效，' + e.message, 'err'); return; }
      content = JSON.stringify(obj, null, 2) + '\n';
    } else {
      content = $('#cfg-raw').value;
    }
    const btn = $('#cfg-save');
    btn.disabled = true; btn.textContent = '正在保存…';
    try {
      const r = await api(`${apiBase}/config-file?kind=${kind}`, { method: 'PUT', body: { path: currentFile, content } });
      toast(r.deployedSync ? '已保存到创意工坊源文件和已部署的副本，重启服务器后生效' : '已保存，请在“部署”中重启服务器使更改生效', 'ok');
      btn.disabled = false; btn.textContent = '保存';
    } catch (e) { btn.disabled = false; btn.textContent = '保存'; toast('保存失败，' + e.message, 'err'); }
  }

  (async () => {
    let files = [];
    try { ({ files } = await api(`${apiBase}/configs?kind=${kind}`)); }
    catch (e) { toast('无法扫描模组文件，' + e.message, 'err'); return; }
    if (!files.length) { toast('此模组没有可编辑的配置文件', 'err'); return; }
    root.innerHTML = `
      <div class="modal-back"><div class="modal" style="width:min(720px,94vw)">
        <h3>⚙ ${esc(title)} · 设置</h3>
        <div class="field"><label>配置文件</label>
          <select id="cfg-file">${files.map((f) => `<option value="${esc(f)}">${esc(f.startsWith('deployed:') ? '(deployed) ' + f.slice(9) : f)}</option>`).join('')}</select></div>
        <div id="cfg-editor"></div>
        <p class="muted" style="font-size:.72rem;margin-top:8px">同目录下会保留一份备份（<span class="mono">.mgr-bak</span>）。下次重启服务器时应用更改。</p>
        <div class="actions">
          <button class="btn ghost" id="cfg-close">关闭</button>
          <button class="btn primary" id="cfg-save">保存</button>
        </div>
      </div></div>`;
    $('#cfg-close').onclick = () => { root.innerHTML = ''; };
    $('#cfg-file').onchange = (e) => openFile(e.target.value);
    $('#cfg-save').onclick = save;
    // Prefer a root-level .json config (the usual feature-toggle file)
    const first = files.find((f) => !f.includes('/') && /\.json$/i.test(f)) || files[0];
    $('#cfg-file').value = first;
    openFile(first);
  })();
}

async function loadInstalledMods(s) {
  try {
    const data = await api(`/servers/${s.id}/mods`);
    const el = $('#mods-installed');
    if (!el) return;
    state.steamCreds = data.steamCredsConfigured;
    if (s.flavor === 'wine' && state.serverId === s.id) loadWorkshopUpdates(s);
    state.modPlatform = data.modPlatform || 'linux';
    // Platform-aware banner + filters
    const banner = $('#mods-platform-banner');
    if (banner && state.modPlatform === 'windows') {
      banner.innerHTML = `✅ <b>支持全部模组类型</b> 此服务器运行的是 <b>Windows 版</b>，支持 UE4SS、PalSchema、Lua 和 pak 模组。官方格式的创意工坊模组通过游戏自带的模组系统安装到<span class="mono">Mods/Workshop</span>，并自动启用，配置文件为
        <span class="mono">PalModSettings.ini</span>。普通 pak 模组安装到 <span class="mono">~mods</span>。重启后生效。`;
      banner.style.borderColor = '#1e4d3d';
      banner.style.color = 'var(--green)';
      banner.style.background = '#12241c';
      const chips = $('#compat-chips');
      if (chips && modState.compat !== 'all') {
        modState.compat = 'all';
        $$('#compat-chips [data-compat]').forEach((x) => x.classList.toggle('active', x.dataset.compat === 'all'));
      }
    }
    el.innerHTML = data.installed.length
      ? `<table><tr><th>模组</th><th>类型</th><th>文件</th><th>来源</th><th></th></tr>
        ${data.installed.map((m) => `<tr>
          <td>${m.meta ? `<a href="${esc(m.meta.url || '#')}" target="_blank">${esc(m.meta.title)}</a>` : esc(m.dir)}</td>
          <td>${m.kind === 'official' ? '<span class="tag" style="color:var(--accent)">官方格式</span>' : '<span class="tag">pak</span>'}
              ${m.serverSupported === false ? '<span class="tag" style="color:var(--amber)" title="Info.json 中没有 IsServer 安装规则，该模组无法在专用服务器加载。请在个人电脑上订阅。">⚠ 仅客户端</span>' : ''}</td>
          <td class="mono" style="font-size:.72rem">${m.files.map(esc).join('<br>')}</td>
          <td>${displayLabel(m.meta?.source || '')}</td>
          <td style="white-space:nowrap">
            <button class="btn small" data-cfg-mod="${esc(m.dir)}" data-cfg-kind="${esc(m.kind)}" data-cfg-title="${esc(m.meta?.title || m.dir)}">⚙ 设置</button>
            <button class="btn small danger" data-rm-mod="${esc(m.dir)}" data-rm-kind="${esc(m.kind)}">移除</button>
          </td>
        </tr>`).join('')}</table>
        <p class="muted" style="font-size:.75rem;margin-top:8px">模组更改将在重启后生效，可前往“部署”操作。</p>`
      : '尚未安装模组。';
    $$('#mods-installed [data-cfg-mod]').forEach((b) => b.onclick = () =>
      modConfigEditor(s, b.dataset.cfgMod, b.dataset.cfgKind, b.dataset.cfgTitle));
    $$('#mods-installed [data-rm-mod]').forEach((b) => b.onclick = async () => {
      const ok = await confirmModal({ title: `确认移除模组“${b.dataset.rmMod}”？`, body: '<p>将从服务器删除文件，下次重启后生效。</p>', confirmText: '移除', danger: true });
      if (!ok) return;
      try { await api(`/servers/${s.id}/mods/${encodeURIComponent(b.dataset.rmMod)}?kind=${b.dataset.rmKind}`, { method: 'DELETE' }); toast('已移除模组，请检查并部署以生效', 'ok'); loadInstalledMods(s); refreshServers(); }
      catch (e) { toast('移除失败，' + e.message, 'err'); }
    });
    const note = $('#mods-creds-note');
    if (note) note.innerHTML = data.steamCredsConfigured ? '' : `
      <p class="muted" style="font-size:.78rem;margin-bottom:10px">
        ⚠️ 一键安装创意工坊模组需要登录 Steam，请在上方的 <b>账号</b> 区域登录。未登录时仍可浏览模组或上传安装 pak 文件。
      </p>`;
  } catch { /* tab switched */ }
}

function drawModResults(s) {
  const el = $('#mods-results');
  if (!el || !modState.results) return;
  const items = modState.results.items;
  const isWinServer = state.modPlatform === 'windows';
  const winOnly = (m) => !isWinServer && (m.compat ? m.compat === 'windows' : m.tags.some((t) => /ue4ss|palschema|lua/i.test(t)));
  const compatBadge = (m) => isWinServer
    ? '<span class="tag" style="color:var(--green)">✔ 本服支持</span> '
    : m.compat === 'pak' ? '<span class="tag" style="color:var(--green)">🐧 兼容 Linux</span> '
    : m.compat === 'windows' ? '<span class="tag" style="color:var(--amber)">🪟 仅支持 Windows</span> '
    : '<span class="tag">❔ 未标注类型，安装时检查 pak 文件</span> ';
  el.innerHTML = items.length ? `<div class="mod-grid">
    ${items.map((m) => `
      <div class="mod-card">
        ${m.preview ? `<img src="${esc(m.preview)}" loading="lazy" alt="">` : '<img alt="">'}
        <div class="body">
          <div class="title">${esc(m.title)}</div>
          <div class="stats">
            ${m.fileSize ? `<span>${fmtBytes(m.fileSize)}</span>` : ''}
            ${m.subscriptions != null ? `<span>👥 ${m.subscriptions}</span>` : ''}
            ${m.timeUpdated ? `<span>更新于 ${new Date(m.timeUpdated).toLocaleDateString()}</span>` : ''}
          </div>
          <div>${compatBadge(m)}${m.clientOnly ? '<span class="tag" style="color:var(--amber)" title="可能是界面模组，只能在玩家电脑上运行，专用服务器无法使用">🖥 可能仅支持客户端</span> ' : ''}${m.tags.slice(0, 4).map((t) => `<span class="tag">${esc(t)}</span>`).join(' ')}</div>
          <div class="actions">
            <a class="btn small ghost" href="${esc(m.url)}" target="_blank">Steam ↗</a>
            <button class="btn small ${winOnly(m) ? '' : 'primary'}" data-install="${m.id}" data-title="${esc(m.title)}" ${winOnly(m) ? 'title="此模组标注为 UE4SS、PalSchema 或 Lua 类型，无法在 Linux 服务器运行"' : ''}>安装</button>
          </div>
        </div>
      </div>`).join('')}
  </div>` : '<span class="muted">未找到结果。</span>';
  $$('#mods-results [data-install]').forEach((b) => b.onclick = async () => {
    const ok = await confirmModal({
      title: `安装“${b.dataset.title}”？`,
      body: `<p>将通过游戏容器中的 DepotDownloader 下载，并安装 ${isWinServer
               ? '到幻兽帕鲁官方模组系统（普通 pak 文件将安装到 <span class="mono">~mods</span> ）'
               : 'pak 文件到 <span class="mono">~mods</span>'}。
             ${state.steamCreds ? '' : '<b>尚未配置 Steam 登录凭据，安装将失败。</b>'}
             重启后生效。</p>`,
      confirmText: '安装',
    });
    if (!ok) return;
    b.disabled = true; b.textContent = '正在安装…';
    try {
      const r = await api(`/servers/${s.id}/mods/install`, { method: 'POST', body: { id: b.dataset.install } });
      const what = r.kind === 'official'
        ? `${r.packageName || r.installed} 通过官方模组系统`
        : (r.files || []).join(', ');
      toast(`已安装 ${what}，请检查并部署以生效`, 'ok');
      if (r.missingDependencies && r.missingDependencies.length) {
        toast(`⚠ 此模组依赖以下模组 ${r.missingDependencies.join(', ')}，请在创意工坊搜索并一并安装，否则无法运行。`, 'err');
      }
      if (r.serverSupported === false) {
        toast('⚠ 此模组仅支持客户端。Info.json 中没有 IsServer 安装规则，专用服务器无法加载。请玩家在自己的电脑上订阅。', 'err');
      }
      loadInstalledMods(s);
      refreshServers();
    } catch (e) { toast('安装失败，' + e.message, 'err'); }
    b.disabled = false; b.textContent = '安装';
  });
}

// ---------------------------------------------------------------- backups
async function renderBackups(v, s) {
  v.innerHTML = `
    <div class="card">
      <h3>世界存档</h3>
      <p class="muted" style="font-size:.8rem;margin-bottom:12px">
        世界存档保存在 <span class="mono">SaveGames/0/&lt;GUID&gt;</span>，可在 Linux 和 Windows 服务器之间迁移。“导出”会下载 .tar.gz 压缩包。“迁移”会把世界复制到另一台受管服务器并设为当前世界，目标服重启后加载该世界。玩家角色会保留。
      </p>
      <div id="saves-list" class="muted">正在加载…</div>
      <div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <input type="file" id="save-import-file" accept=".gz,.tgz" style="display:none">
        <button class="btn" id="save-import-btn">⬆ 导入世界（.tar.gz）</button>
        <span class="muted" style="font-size:.75rem">会覆盖相同 GUID 的世界，导入后需要重启。</span>
      </div>
    </div>
    <div class="card">
      <h3>备份</h3>
      <p class="muted" style="font-size:.8rem;margin-bottom:12px">
        备份会将以下目录中的存档打包为 tar.gz 文件 <span class="mono">/palworld/backups</span>。可在“设置 → 容器备份”中通过 <span class="mono">BACKUP_ENABLED</span> / <span class="mono">BACKUP_CRON_EXPRESSION</span> 配置定时备份。
      </p>
      <button class="btn primary" id="bk-create">💾 立即备份</button>
      <div id="bk-list" class="muted" style="margin-top:14px">正在加载…</div>
    </div>`;
  const load = async () => {
    try {
      const backups = await api(`/servers/${s.id}/backups`);
      const el = $('#bk-list');
      if (!el) return;
      el.innerHTML = backups.length
        ? `<table><tr><th>文件名</th><th>日期</th><th>大小</th><th></th></tr>
          ${backups.map((b) => `<tr>
            <td class="mono" style="font-size:.78rem">${esc(b.name)}</td>
            <td>${esc((b.date || '').replace('T', ' '))}</td>
            <td>${fmtBytes(b.size)}</td>
            <td>
              <a class="btn small ghost" href="/api/servers/${s.id}/backups/${encodeURIComponent(b.name)}/download">下载</a>
              <button class="btn small danger" data-del-bk="${esc(b.name)}">删除</button>
            </td>
          </tr>`).join('')}</table>`
        : '暂无备份。';
      $$('#bk-list [data-del-bk]').forEach((btn) => btn.onclick = async () => {
        const ok = await confirmModal({ title: '确认删除备份？', body: `<p class="mono">${esc(btn.dataset.delBk)}</p>`, confirmText: '删除', danger: true });
        if (!ok) return;
        try { await api(`/servers/${s.id}/backups/${encodeURIComponent(btn.dataset.delBk)}`, { method: 'DELETE' }); toast('已删除备份', 'ok'); load(); }
        catch (e) { toast('删除失败，' + e.message, 'err'); }
      });
    } catch (e) { const el = $('#bk-list'); if (el) el.innerHTML = `<span class="val-bad">获取备份列表失败，${esc(e.message)}</span>`; }
  };
  const loadSaves = async () => {
    try {
      const data = await api(`/servers/${s.id}/saves`);
      const el = $('#saves-list');
      if (!el) return;
      const others = state.servers.filter((x) => x.id !== s.id);
      el.innerHTML = data.saves.length
        ? `<table><tr><th>世界 GUID</th><th>大小</th><th>修改时间</th><th></th></tr>
          ${data.saves.map((w) => `<tr>
            <td class="mono" style="font-size:.75rem">${esc(w.guid)} ${w.active ? '<span class="tag" style="color:var(--green)">当前世界</span>' : ''}</td>
            <td>${fmtBytes(w.sizeKb * 1024)}</td>
            <td>${esc((w.mtime || '').replace('T', ' '))}</td>
            <td style="white-space:nowrap">
              <a class="btn small ghost" href="/api/servers/${s.id}/saves/${w.guid}/export">导出</a>
              ${others.length ? `<button class="btn small" data-migrate="${w.guid}">迁移至…</button>` : ''}
            </td>
          </tr>`).join('')}</table>`
        : '此服务器尚无世界存档。';
      $$('#saves-list [data-migrate]').forEach((btn) => btn.onclick = async () => {
        const guid = btn.dataset.migrate;
        const root = $('#modal-root');
        root.innerHTML = `
          <div class="modal-back"><div class="modal">
            <h3>迁移世界到其他服务器</h3>
            <p class="muted" style="font-size:.8rem">世界 <span class="mono">${esc(guid)}</span> 来自 <b>${esc(s.name)}</b>。目标服中相同 GUID 的世界将被 <b>覆盖</b>，并将切换至迁移后的世界，重启后生效。</p>
            <div class="field"><label>目标服务器</label>
              <select id="mig-target">${others.map((o) => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select></div>
            <div class="field"><label><input type="checkbox" id="mig-newguid"> 在目标服上分配新的世界 GUID</label>
              <p class="muted" style="font-size:.72rem;margin-top:4px">⚠ 分配新 GUID 后，客户端会将其视为未探索的世界。玩家角色和已解锁的快速旅行功能会保留，但地图探索进度和已发现的传送点图标会重置。若要让原有玩家整体迁移，请保留相同的 GUID。</p></div>
            <div class="field"><label><input type="checkbox" id="mig-stripwo" checked> 删除 WorldOption.sav（如有），以便使用目标服的环境变量设置</label></div>
            <div class="field"><label><input type="checkbox" id="mig-restart" checked> 迁移后重启目标服（提前 60 秒发布倒计时公告）</label></div>
            <div class="actions">
              <button class="btn ghost" id="mig-cancel">取消</button>
              <button class="btn danger" id="mig-go">迁移世界</button>
            </div>
          </div></div>`;
        $('#mig-cancel').onclick = () => { root.innerHTML = ''; };
        $('#mig-go').onclick = async () => {
          const to = $('#mig-target').value;
          const restart = $('#mig-restart').checked;
          $('#mig-go').disabled = true; $('#mig-go').textContent = '正在迁移…';
          try {
            const r = await api('/saves/migrate', { method: 'POST', body: {
              from: s.id, to, guid, restart, countdownSeconds: restart ? 60 : 0,
              assignNewGuid: $('#mig-newguid').checked, stripWorldOption: $('#mig-stripwo').checked,
            } });
            root.innerHTML = '';
            toast(`世界已迁移至 ${to}，GUID 为 ${r.migrated}${r.job ? '，目标服正在重启' : '，请重启目标服加载存档'}`, 'ok');
            if (r.hasWorldOption) toast('注意，存档中的 WorldOption.sav 会覆盖目标服的环境变量设置', 'err');
            if (r.job) watchJob(r.job, s);
          } catch (e) { $('#mig-go').disabled = false; $('#mig-go').textContent = '迁移世界'; toast('迁移失败，' + e.message, 'err'); }
        };
      });
    } catch (e) { const el = $('#saves-list'); if (el) el.innerHTML = `<span class="val-bad">${esc(e.message)}</span>`; }
  };
  $('#save-import-btn').onclick = () => $('#save-import-file').click();
  $('#save-import-file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="modal-back"><div class="modal">
        <h3>导入世界，来源 ${esc(f.name)}？</h3>
        <p class="muted" style="font-size:.8rem">导入后将切换至该世界。存档副本仅属于 <b>${esc(s.name)}</b>，不会影响原服务器。</p>
        <div class="field"><label><input type="checkbox" id="imp-newguid"> 分配新的世界 GUID</label>
          <p class="muted" style="font-size:.72rem;margin-top:4px">⚠ 分配新 GUID 后，客户端会将其视为未探索的世界。玩家角色和已解锁的快速旅行功能会保留，但地图探索进度和已发现的传送点图标会重置。若要让原有玩家整体迁移，请保留相同的 GUID。</p></div>
        <div class="field"><label><input type="checkbox" id="imp-stripwo" checked> 删除 WorldOption.sav（如有），以便使用本服的环境变量设置</label></div>
        <div class="field"><label><input type="checkbox" id="imp-restart" checked> 导入后重启（提前 60 秒发布倒计时公告）</label></div>
        <div class="actions">
          <button class="btn ghost" id="imp-cancel">取消</button>
          <button class="btn danger" id="imp-go">导入世界</button>
        </div>
      </div></div>`;
    const close = () => { root.innerHTML = ''; $('#save-import-file').value = ''; };
    $('#imp-cancel').onclick = close;
    $('#imp-go').onclick = async () => {
      const qs = new URLSearchParams({
        newGuid: $('#imp-newguid').checked ? '1' : '0',
        stripWorldOption: $('#imp-stripwo').checked ? '1' : '0',
        restart: $('#imp-restart').checked ? '1' : '0',
        countdown: '60',
      });
      $('#imp-go').disabled = true; $('#imp-go').textContent = '正在上传…';
      try {
        const res = await fetch(`/api/servers/${s.id}/saves/import?${qs}`, { method: 'POST', body: f });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || res.status);
        close();
        toast(`世界已导入，GUID 为 ${data.imported}${data.job ? '，正在重启' : '，请重启以加载'}`, 'ok');
        if (data.hasWorldOption) toast('注意，此世界中的 WorldOption.sav 会覆盖环境变量设置', 'err');
        if (data.job) watchJob(data.job, s);
        loadSaves();
      } catch (err) { $('#imp-go').disabled = false; $('#imp-go').textContent = '导入世界'; toast('导入失败，' + err.message, 'err'); }
    };
  };
  loadSaves();

  $('#bk-create').onclick = async () => {
    const btn = $('#bk-create');
    btn.disabled = true; btn.textContent = '正在创建备份…';
    try {
      await api(`/servers/${s.id}/backups`, { method: 'POST' });
      toast('已创建备份', 'ok');
      load();
    } catch (e) { toast('备份失败，' + e.message, 'err'); }
    btn.disabled = false; btn.textContent = '💾 立即备份';
  };
  load();
}

// ---------------------------------------------------------------- logs
async function renderLogs(v, s) {
  v.innerHTML = `
    <div style="display:flex;gap:10px;margin-bottom:12px;align-items:center">
      <button class="btn small" id="logs-refresh">↻ 刷新</button>
      <span class="muted" style="font-size:.78rem">容器最近 200 行输出</span>
    </div>
    <pre class="logs" id="logs-pre">正在加载…</pre>`;
  const load = async () => {
    try {
      const r = await api(`/servers/${s.id}/logs?tail=200`);
      const pre = $('#logs-pre');
      if (pre) { pre.textContent = r.logs || '(empty)'; pre.scrollTop = pre.scrollHeight; }
    } catch (e) { const pre = $('#logs-pre'); if (pre) pre.textContent = '加载日志失败，' + e.message; }
  };
  $('#logs-refresh').onclick = load;
  load();
}

// ---------------------------------------------------------------- rename
function renameServerModal(s) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-back"><div class="modal">
      <h3>重命名服务器</h3>
      <p class="muted" style="font-size:.78rem;margin-bottom:12px">
        仅修改面板中的显示名称。要修改游戏内名称，请在“设置”中更改
        <b>服务器名称（ServerName）</b> 并部署。
      </p>
      <div class="field"><label>显示名称</label><input type="text" id="rn-name" value="${esc(s.name)}" maxlength="60"></div>
      <div class="actions">
        <button class="btn ghost" id="rn-cancel">取消</button>
        <button class="btn primary" id="rn-save">保存</button>
      </div>
    </div></div>`;
  const save = async () => {
    const name = $('#rn-name').value.trim();
    if (!name) { toast('名称不能为空', 'err'); return; }
    try {
      await api(`/servers/${s.id}`, { method: 'PATCH', body: { name } });
      root.innerHTML = '';
      toast('服务器已重命名', 'ok');
      await refreshServers();
    } catch (e) { toast('重命名失败，' + e.message, 'err'); }
  };
  $('#rn-cancel').onclick = () => { root.innerHTML = ''; };
  $('#rn-save').onclick = save;
  $('#rn-name').onkeydown = (e) => { if (e.key === 'Enter') save(); };
  $('#rn-name').focus();
  $('#rn-name').select();
}
$('#rename-btn').onclick = () => { const s = currentServer(); if (s) renameServerModal(s); };

// ---------------------------------------------------------------- mobile sidebar drawer
function setSidebar(open) {
  document.body.classList.toggle('sidebar-open', open);
  $('#menu-btn').setAttribute('aria-expanded', String(open));
}
$('#menu-btn').onclick = () => setSidebar(!document.body.classList.contains('sidebar-open'));
$('#sidebar-back').onclick = () => setSidebar(false);

// ---------------------------------------------------------------- init
(async function init() {
  try { state.canned = await api('/canned-messages'); } catch { /* defaults */ }
  await refreshServers();
  state.pollTimer = setInterval(refreshServers, 10000);
  renderView();
})();
