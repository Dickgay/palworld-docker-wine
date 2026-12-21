'use strict';

let workshopTimer;
async function loadWorkshopUpdates(s, method = 'GET', body) {
  clearTimeout(workshopTimer);
  const el = $('#workshop-updates');
  if (!el || s.id !== state.serverId) return;
  const path = '/servers/' + s.id + '/workshop-updates';
  const refresh = () => {
    if (el.isConnected && state.serverId === s.id) loadWorkshopUpdates(s);
  };
  el.hidden = false;
  el.className = 'card workshop-card';
  el.inert = true;
  let data;
  try {
    data = await api(path, { method, body });
  } catch (err) {
    if (method !== 'GET') { toast(err.message, 'err'); refresh(); return; }
    el.innerHTML = '<span class="val-bad">加载模组更新状态失败，' + esc(err.message) + '</span> <button class="btn small">重试</button>';
    $('button', el).onclick = refresh;
    return;
  } finally { el.inert = false; }
  if (!el.isConnected || state.serverId !== s.id) return;
  const { enabled, excluded, items, running, transaction } = data;
  const ready = items.filter(m => m.available && !excluded.includes(m.id));
  const locked = running || transaction ? 'disabled' : '';
  const fmt = t => t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '尚未检查';
  const rows = items.map(m => {
    const skipped = excluded.includes(m.id);
    const label = m.reason || (m.available ? '有更新' : '已是最新');
    return `<tr>
      <td><a href="https://steamcommunity.com/sharedfiles/filedetails/?id=${esc(m.id)}" target="_blank" rel="noopener">${esc(m.title)}</a>
        <div class="muted mono">${esc(m.version)}</div></td>
      <td><span class="${m.reason ? 'muted' : m.available ? 'warn-text' : 'val-ok'}">${esc(label)}</span>
        <div class="muted">${m.updated ? esc(fmt(m.updated)) : ''}</div></td>
      <td><label><input type="checkbox" data-include="${esc(m.id)}" ${skipped ? '' : 'checked'} ${m.reason ? 'disabled' : locked}>
        ${skipped ? '已排除' : '参与批量更新'}</label></td>
      <td>${m.available ? `<button class="btn small" data-update="${esc(m.id)}" ${locked}>单独更新</button>` : ''}</td>
    </tr>`;
  }).join('');
  el.innerHTML = `
    <div class="wu-bar"><h3>创意工坊更新</h3>
      <label><input type="checkbox" id="wu-enable" ${enabled ? 'checked' : ''} ${locked}> 无人在线时自动更新</label>
    </div>
    <p class="muted">开启后每小时检查一次。仅更新已启用的官方格式专服模组。更新前自动备份世界和模组，重启验证失败时尝试回滚模组。排除项也会跳过一键更新。</p>
    <div class="wu-bar">
      <span class="muted">上次检查　${esc(fmt(data.checkedAt))}</span>
      <button class="btn small" id="wu-check" ${locked}>检查更新</button>
      ${transaction && !running ? '<button class="btn danger small" id="wu-recover">恢复上次更新</button>' :
        `<button class="btn primary small" id="wu-all" ${ready.length ? locked : 'disabled'}>一键更新（${ready.length}）</button>`}
    </div>
    <div role="status" class="${running ? 'warn-text' : data.error ? 'val-bad' : 'val-ok'}">${esc(running || data.message || '点击「检查更新」对比本地与 Steam 的文件版本。')}</div>
    ${rows ? `<div class="wu-table"><table><thead><tr><th>模组及本地版本</th><th>状态及工坊更新时间</th><th>自动与批量</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
    ${data.snapshot ? `<p class="muted">最近模组备份　<span class="mono">server/.manager-updates/${esc(data.snapshot)}/original</span>（保留最近 3 次成功更新）</p>` : ''}`;
  const save = (enabled, excluded) => loadWorkshopUpdates(s, 'PUT', { enabled, excluded });
  $('#wu-enable', el).onchange = e => save(e.target.checked, excluded);
  $$('[data-include]', el).forEach(box => box.onchange = () => {
    const ids = new Set(excluded);
    if (box.checked) ids.delete(box.dataset.include); else ids.add(box.dataset.include);
    save(enabled, [...ids]);
  });
  $('#wu-check', el).onclick = () => loadWorkshopUpdates(s, 'POST', { mode: 'check' });
  const submit = async (mode, id) => {
    const targets = id ? items.filter(m => m.id === id) : ready;
    const ok = await confirmModal({
      title: mode === 'recover' ? '恢复上次更新前的模组？' : '确认更新并重启游戏服？',
      body: mode === 'recover' ? '<p>将恢复备份的模组文件并重新启动游戏服。不会覆盖世界进度。</p>' :
        '<p>' + targets.map(m => esc(m.title)).join('、') + '</p><p>有人在线时会暂缓。系统会先备份，再重启并验证。单独更新允许更新已排除项。</p>',
      confirmText: mode === 'recover' ? '恢复' : '更新并重启'
    });
    if (ok && el.isConnected) loadWorkshopUpdates(s, 'POST', { mode, id });
  };
  const all = $('#wu-all', el);
  if (all) all.onclick = () => submit('apply');
  const recover = $('#wu-recover', el);
  if (recover) recover.onclick = () => submit('recover');
  $$('[data-update]', el).forEach(btn => btn.onclick = () => submit('apply', btn.dataset.update));
  if (running) workshopTimer = setTimeout(refresh, 3000);
}
