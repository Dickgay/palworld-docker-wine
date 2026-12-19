'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palworld-locale-'));
process.env.MANAGER_CONFIG_DIR = dir;
process.env.MANAGER_DATA_DIR = path.join(dir, 'data');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const schema = require('../config/settings-schema.json');
const messages = require('../config/canned-messages.json');
const { loadSchema, loadCannedMessages } = require('../server/config');
const write = (file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data));

test('existing config volumes get localized labels and retain all game values and validation rules', () => {
  write('settings-schema.json', schema);
  const localized = loadSchema();
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const context = { document: { querySelector: () => ({}), querySelectorAll: () => [] } };
  vm.runInNewContext(app.slice(0, app.indexOf('(async function init()')), context);
  assert.equal(localized.settings.length, schema.settings.length);
  for (const name of localized.categories) assert.match(name, /\p{Script=Han}/u);
  for (const [i, item] of localized.settings.entries()) {
    const { label, category, description, patternHint, ...values } = item;
    const { category: oldCategory, description: oldDesc, patternHint: oldHint, ...oldValues } = schema.settings[i];
    assert.deepEqual(values, oldValues);
    assert.ok(localized.categories.includes(category), item.env);
    for (const text of [label, description, ...(oldHint ? [patternHint] : [])]) {
      assert.match(text, /\p{Script=Han}/u, item.env);
    }
    const row = context.settingRow({ ...item, effective: item.default });
    assert.ok(row.includes(label));
    for (const value of item.enum || []) {
      const text = context.displaySetting(item, value);
      assert.notEqual(text, value);
      assert.ok(row.includes('value="' + value + '"'));
      assert.ok(row.includes('>' + text + '</option>'));
    }
  }
});

test('built-in announcements are localized without rewriting custom entries or countdown placeholders', () => {
  const custom = 'Keep this custom notice {time}';
  const input = { ...messages, announcements: [...messages.announcements, custom] };
  write('canned-messages.json', input);
  const result = loadCannedMessages();
  assert.equal(result.announcements.pop(), custom);
  for (const msg of Object.values(result).flat()) assert.match(msg, /\p{Script=Han}/u);
  for (const msg of result.rebootCountdown) assert.ok(msg.includes('{time}'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'canned-messages.json'))), input);
});
