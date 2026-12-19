const fs = require('fs');
const path = require('path');
// Keep translations outside the persistent config volume so existing installs see them too.
const zh = require('./zh-CN.json');

const CONFIG_DIR = process.env.MANAGER_CONFIG_DIR || path.join(__dirname, '..', 'config');
const DATA_DIR = process.env.MANAGER_DATA_DIR || path.join(__dirname, '..', 'data');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8'));
}

function loadServers() {
  return readJson('servers.json');
}

function saveServers(data) {
  fs.writeFileSync(path.join(CONFIG_DIR, 'servers.json'), JSON.stringify(data, null, 2));
}

function loadSchema() {
  const schema = readJson('settings-schema.json');
  schema.categories = schema.categories.map((key) => zh.categories[key] || key);
  for (const setting of schema.settings) {
    setting.category = zh.categories[setting.category] || setting.category;
    const text = zh.settings[setting.env];
    if (text) Object.assign(setting, text);
  }
  return schema;
}

function loadCannedMessages() {
  const messages = readJson('canned-messages.json');
  // Translate only bundled defaults, leaving user-authored messages on disk intact.
  for (const key of ['announcements', 'rebootCountdown', 'rebootComplete']) {
    if (Array.isArray(messages[key])) {
      messages[key] = messages[key].map((msg) => Object.hasOwn(zh.messages, msg) ? zh.messages[msg] : msg);
    }
  }
  return messages;
}

function saveCannedMessages(msgs) {
  fs.writeFileSync(path.join(CONFIG_DIR, 'canned-messages.json'), JSON.stringify(msgs, null, 2));
}

function getServer(id) {
  const s = loadServers().servers.find((x) => x.id === id);
  if (!s) { const e = new Error(`找不到服务器 ${id}`); e.status = 404; throw e; }
  return s;
}

function appendHistory(kind, entry) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
  fs.appendFileSync(path.join(DATA_DIR, `${kind}.jsonl`), line + '\n');
}

function readHistory(kind, limit = 50) {
  const file = path.join(DATA_DIR, `${kind}.jsonl`);
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
}

module.exports = { CONFIG_DIR, DATA_DIR, loadServers, saveServers, loadSchema, loadCannedMessages, saveCannedMessages, getServer, appendHistory, readHistory };
