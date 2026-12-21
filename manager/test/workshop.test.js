'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(tmpdir(), 'pw-updates-'));
process.env.MANAGER_DATA_DIR = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const workshop = require('../server/workshop');
const mods = require('../server/mods');
const { dockerctl } = require('../server/dockerctl');
const { PalApi } = require('../server/palapi');
const info = { PackageName: 'PalArmy', Version: '2.0.11.0', InstallRule: [{IsServer:true}] };
const id = '3777777181';
const manifest = '383534110204906901';
const detail = { id, appId: 1623730, manifest };
const text = id + ' ' + manifest + ' ' + Buffer.from('\uFEFF' + JSON.stringify(info)).toString('base64');
const ini = 'bGlobalEnableMod=True\r\nActiveModList=PalArmy\r\n';
const rows = workshop.inventory(text, ini);
const s = { id: 'test', flavor: 'wine', containerName: 'game', apiUrl: 'http://test', serviceName: 'game', composeFile: path.join(dir,'compose.yml') };
fs.writeFileSync(s.composeFile, 'services: {game: {environment: {}}}');

test('BOM and 64-bit manifest comparison, not upload dates', () => {
  assert.equal(rows[0].pkg, info.PackageName);
  assert.equal(rows[0].active, true);
  assert.equal(workshop.compare(rows, [detail])[0].available, false);
  const changed = workshop.compare(rows, [{...detail, manifest: '383534110204906902'}]);
  assert.equal(changed[0].available, true);
  assert.equal(workshop.select(changed,[id]).length,0);
  assert.equal(workshop.select(changed,[id],id).length,1);
});
test('unknown, disabled, client-only and wrong-app mods stay untouched', () => {
  const inactive = workshop.inventory(text,'bGlobalEnableMod=True');
  assert.equal(workshop.compare(inactive,[{...detail, manifest:'1'}])[0].available,false);
  for (const remote of [[], [{...detail, manifest:null}], [{...detail, manifest:'1',appId:10}]]) {
    assert.ok(workshop.compare(rows,remote)[0].reason);
  }
  for (const invalid of [{PackageName:'Other'}, {InstallRule:[]}, {Dependencies:['missing']}]) {
    assert.throws(() => workshop.validatePackage({...info,...invalid},rows[0],new Set()));
  }
});
test('server-specific persistent settings and fail-closed player checks', () => {
  assert.equal(workshop.status(s).enabled,false);
  assert.throws(() => workshop.configure(s,{enabled:true,excluded:['../bad']}));
  workshop.configure(s,{enabled:true,excluded:[id,id]});
  assert.deepEqual(workshop.status(s).excluded,[id]);
  assert.equal(workshop.status({...s,id:'other'}).enabled,false);
  assert.equal(workshop.idle({players:[]},{currentplayernum:0}),true);
  assert.equal(workshop.idle({players:[]},{}),false);
  assert.equal(workshop.idle({players:[{}]},{currentplayernum:0}),false);
});
test('check is read-only and automatic updates stop when a player connects', async t => {
  const mock = (obj,key,fn) => t.mock.method(obj,key,fn);
  mock(dockerctl,'containerState',async () => ({status:'running',startedAt:'2026-12-01T00:00:00Z'}));
  mock(mods,'readSafeMode',async () => false);
  mock(dockerctl,'exec',async () => ini);
  mock(dockerctl,'execInput',async (c,args) => {
    assert.equal(args.at(-1),'inspect');
    return {code:0,stdout:text};
  });
  mock(mods,'getDetails',async () => [{...detail,manifest:'12'}]);
  mock(PalApi.prototype,'players',async () => ({players:[{}]}));
  mock(PalApi.prototype,'metrics',async () => ({currentplayernum:1}));
  workshop.configure(s,{enabled:true,excluded:[]});
  const first = workshop.start(s,'check');
  assert.throws(() => workshop.start(s,'auto'),/其他任务/);
  assert.equal((await first).items[0].available,true);
  assert.match((await workshop.start(s,'auto')).message,/玩家在线/);
  assert.equal(dockerctl.execInput.mock.callCount(),2);
});
test('Linux filesystem transaction preserves settings, refuses patched Lua and restores mods', {skip:process.platform !== 'linux'}, () => {
  const temp = fs.mkdtempSync(path.join(dir,'fixture-'));
  const script = fs.readFileSync(path.join(__dirname,'../server/workshop.sh'),'utf8').replace('cd /palworld','cd "$TEST_VOLUME"');
  const tx = '98bb457d-0f67-44d2-93ec-d2fcf20a831c';
  const execute = (op,...args) => execFileSync('bash',['-c',script,'test',op,...args],{env:{...process.env,TEST_VOLUME:temp},encoding:'utf8'});
  const write = (file,body) => { fs.mkdirSync(path.dirname(path.join(temp,file)),{recursive:true});fs.writeFileSync(path.join(temp,file),body); };
  const read = file => fs.readFileSync(path.join(temp,file),'utf8');
  const base = 'Pal/Binaries/Win64/Mods';
  const live = base + '/NativeMods/UE4SS/Mods/PalArmy/Scripts';
  const old = base + '/Workshop/' + id;
  const stage = '.manager-updates/' + tx + '/new/' + id;
  const guid = 'A'.repeat(32);
  write('Pal/Saved/Config/WindowsServer/GameUserSettings.ini','DedicatedServerName='+guid+'\r\n');
  for (const name of ['Level','LevelMeta']) write('Pal/Saved/SaveGames/0/'+guid+'/'+name+'.sav','save');
  write(old+'/Info.json',JSON.stringify(info));
  write(old+'/.DepotDownloader/1623730_'+manifest+'.manifest','ok');
  write(old+'/Scripts/main.lua','v1');
  write(old+'/Scripts/config.lua','custom');
  write(live+'/main.lua','patched');
  assert.equal(workshop.inventory(execute('inspect'),ini)[0].local,manifest);
  execute('init',tx);
  write(stage+'/Info.json',JSON.stringify(info));
  write(stage+'/.DepotDownloader/1623730_12.manifest','ok');
  write(stage+'/Scripts/main.lua','v2');
  write(stage+'/Scripts/config.lua','default');
  assert.throws(() => execute('prepare',tx,id,'PalArmy','12'));
  write(live+'/main.lua','v1');
  execute('prepare',tx,id,'PalArmy','12');
  execute('apply',tx,id);
  assert.equal(read(old+'/Scripts/config.lua'),'custom');
  assert.equal(read(old+'/Scripts/main.lua'),'v2');
  assert.equal(fs.readdirSync(path.join(temp,'backups')).length,1);
  execute('rollback',tx);
  assert.equal(read(old+'/Scripts/main.lua'),'v1');
  assert.equal(read(old+'/Scripts/config.lua'),'custom');
});
