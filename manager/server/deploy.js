const crypto = require('crypto');
const { PalApi } = require('./palapi');
const { readEnv, updateEnv, syncPorts } = require('./compose');
const { dockerctl } = require('./dockerctl');
const { validateUpdates, compareWithLive, compareImageEnv } = require('./schema');
const { appendHistory, loadServers, saveServers } = require('./config');

const jobs = new Map(); // id -> job

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function newJob(serverId, kind) {
  const job = {
    id: crypto.randomUUID(),
    serverId,
    kind,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    steps: [],
    error: null,
    validation: null,
  };
  jobs.set(job.id, job);
  // keep the map from growing forever
  if (jobs.size > 100) jobs.delete(jobs.keys().next().value);
  return job;
}

function step(job, name) {
  const s = { name, status: 'running', detail: '', startedAt: new Date().toISOString(), finishedAt: null };
  job.steps.push(s);
  return {
    ok(detail = '') { s.status = 'ok'; s.detail = detail; s.finishedAt = new Date().toISOString(); },
    warn(detail) { s.status = 'warn'; s.detail = detail; s.finishedAt = new Date().toISOString(); },
    fail(detail) { s.status = 'failed'; s.detail = detail; s.finishedAt = new Date().toISOString(); },
    note(detail) { s.detail = detail; },
  };
}

const statusLabels = {
  created: '已创建', restarting: '正在重启', running: '运行中', removing: '正在移除',
  paused: '已暂停', exited: '已退出', dead: '异常终止', missing: '未找到容器',
  none: '未配置', starting: '启动中', healthy: '正常', unhealthy: '异常',
};
function statusText(value) { return statusLabels[value] || value; }

function fmtCountdown(sec) {
  if (sec >= 60) {
    const m = Math.round(sec / 60);
    return `${m} 分钟`;
  }
  return `${sec} 秒`;
}

/**
 * Deploy pipeline:
 *  1. validate updates          (skipped for plain reboot)
 *  2. announce countdown        (canned message, {time} placeholder)
 *  3. save world via REST
 *  4. write compose env         (timestamped backup kept)
 *  5. docker compose up -d      (graceful recreate; image saves + backs up on SIGTERM)
 *  6. wait for healthy + REST up
 *  7. validate live settings vs desired
 *  8. optional completion announcement
 */
async function startDeploy(server, opts) {
  const {
    updates = {},           // { ENV: value|null }
    countdownSeconds = 60,
    message = '服务器将在 {time}后重启并应用新设置！',
    completeMessage = null,
    reboot = true,
  } = opts;

  const hasUpdates = Object.keys(updates).length > 0;
  const normalized = hasUpdates ? validateUpdates(updates, server) : {};
  const job = newJob(server.id, hasUpdates ? (reboot ? 'settings+reboot' : 'settings-only') : 'reboot');

  (async () => {
    try {
      // Stopped / never-launched servers skip the countdown and REST save —
      // there is nobody to warn and no API to reach; compose up starts them.
      const wasRunning = (await dockerctl.containerState(server.containerName)).status === 'running';
      if (!wasRunning && reboot) job.kind = hasUpdates ? 'settings+start' : 'start';

      // --- announce countdown -------------------------------------------
      if (reboot && countdownSeconds > 0 && wasRunning) {
        const st = step(job, `发送重启倒计时公告（${fmtCountdown(countdownSeconds)}）`);
        try {
          const api = new PalApi(server);
          const marks = [countdownSeconds, 60, 30, 10]
            .filter((m, i, a) => m <= countdownSeconds && a.indexOf(m) === i)
            .sort((a, b) => b - a);
          for (let i = 0; i < marks.length; i++) {
            const msg = message.replace(/\{time\}/g, fmtCountdown(marks[i]));
            await api.announce(msg);
            st.note(`已发送倒计时公告，距离重启还有 ${fmtCountdown(marks[i])}`);
            const next = marks[i + 1] ?? 0;
            await sleep((marks[i] - next) * 1000);
          }
          st.ok(`已发送 ${marks.length} 条公告`);
        } catch (e) {
          st.warn(`发送公告失败（${e.message}），继续部署`);
        }
      }

      // --- save world ---------------------------------------------------
      if (reboot && wasRunning) {
        const st = step(job, '保存世界');
        try { await new PalApi(server).save(); st.ok(); }
        catch (e) { st.warn(`通过 REST API 存档失败（${e.message}），容器正常停止时还会自动存档`); }
      }

      // --- write compose ------------------------------------------------
      if (hasUpdates) {
        const st = step(job, '更新 docker-compose.yml');
        // Old effective port values, read before the env update, drive the
        // port-mapping cutover below.
        const oldEnv = readEnv(server.composeFile, server.serviceName);
        const backup = updateEnv(server.composeFile, server.serviceName, normalized);
        st.ok(`已写入 ${Object.keys(normalized).length} 项设置，备份文件为 ${backup.split('/').pop()}`);

        // --- port cutover: keep `ports:` mappings in step with the envs ---
        if ('PUBLIC_PORT' in normalized || 'QUERY_PORT' in normalized) {
          const st2 = step(job, '同步 Compose 端口映射');
          try {
            const cut = {};
            if ('PUBLIC_PORT' in normalized && normalized.PUBLIC_PORT != null) {
              cut.gamePort = { old: Number(oldEnv.PUBLIC_PORT || server.gamePort || 8211), new: Number(normalized.PUBLIC_PORT) };
            }
            if ('QUERY_PORT' in normalized && normalized.QUERY_PORT != null) {
              cut.queryPort = { old: Number(oldEnv.QUERY_PORT || 27015), new: Number(normalized.QUERY_PORT) };
            }
            const rewrites = syncPorts(server.composeFile, server.serviceName, cut);
            if (cut.gamePort && rewrites.length) {
              // keep the registry's host-port bookkeeping (used for conflict checks)
              const data = loadServers();
              const entry = data.servers.find((x) => x.id === server.id);
              if (entry && entry.gamePort) { entry.gamePort = cut.gamePort.new; saveServers(data); }
            }
            st2.ok(rewrites.length ? rewrites.join(', ') : '端口映射已匹配，无需更改');
          } catch (e) {
            st2.warn(`同步端口映射失败（${e.message}），请手动更新 ports 配置`);
          }
        }
      }

      if (reboot) {
        // --- recreate / start -------------------------------------------
        const st = step(job, wasRunning ? '重建容器' : '启动容器');
        await dockerctl.composeUp(server, !hasUpdates); // env change triggers recreate on its own
        st.ok();

        // --- wait for healthy -------------------------------------------
        const st2 = step(job, '等待服务器上线');
        const deadline = Date.now() + 15 * 60 * 1000;
        let online = false;
        while (Date.now() < deadline) {
          await sleep(5000);
          const state = await dockerctl.containerState(server.containerName);
          st2.note(`容器状态为 ${statusText(state.status)}，健康检查为 ${statusText(state.health)}`);
          if (state.status === 'running') {
            try { await new PalApi(server).info(); online = true; break; } catch { /* not up yet */ }
          }
          if (state.status === 'exited' || state.status === 'dead') {
            throw new Error(`启动过程中容器状态变为“${statusText(state.status)}”，请检查日志`);
          }
        }
        if (!online) throw new Error('等待 15 分钟后服务器仍未上线');
        st2.ok('REST API 响应正常');
      }

      // --- validate -----------------------------------------------------
      if (hasUpdates && reboot) {
        const st = step(job, '核对已应用的设置');
        try {
          const live = await new PalApi(server).settings();
          const results = compareWithLive(normalized, live);
          try {
            const cenv = await dockerctl.containerEnv(server.containerName);
            results.push(...compareImageEnv(normalized, cenv));
          } catch { /* container env unavailable */ }
          job.validation = results;
          const bad = results.filter((r) => r.ok === false);
          if (bad.length) st.warn(`有 ${bad.length} 项设置不匹配，涉及 ${bad.map((b) => b.iniKey).join(', ')}`);
          else st.ok(`已核对服务器上的 ${results.length} 项设置`);
        } catch (e) {
          st.warn(`无法校验设置（${e.message}）`);
        }
      }

      // --- completion announcement -------------------------------------
      if (reboot && completeMessage) {
        const st = step(job, '发送部署完成公告');
        try { await new PalApi(server).announce(completeMessage); st.ok(); }
        catch (e) { st.warn(e.message); }
      }

      job.status = 'succeeded';
    } catch (e) {
      job.error = e.message;
      job.status = 'failed';
      const last = job.steps[job.steps.length - 1];
      if (last && last.status === 'running') {
        last.status = 'failed';
        last.detail = e.message;
        last.finishedAt = new Date().toISOString();
      }
    } finally {
      job.finishedAt = new Date().toISOString();
      appendHistory('deploys', {
        serverId: server.id, jobId: job.id, kind: job.kind, status: job.status,
        updates: Object.keys(normalized), error: job.error,
      });
    }
  })();

  return job;
}

function getJob(id) { return jobs.get(id) || null; }
function listJobs(serverId) {
  return [...jobs.values()].filter((j) => !serverId || j.serverId === serverId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

module.exports = { startDeploy, getJob, listJobs };
