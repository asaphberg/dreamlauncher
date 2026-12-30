'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { KILL_STALL_MAX_SECONDS, KILL_STALL_MIN_SECONDS, createKillWatchState, readKillWatchSettings, normalizeKillStallTimeoutSeconds, observeKill, resetKillWatch, shouldReloadForKillStall } = require('../kill-watch');

test('timer configurável mantém 15 minutos como padrão e limita valores inseguros', () => {
  assert.equal(normalizeKillStallTimeoutSeconds(undefined), 900);
  assert.equal(normalizeKillStallTimeoutSeconds(75), 75);
  assert.equal(normalizeKillStallTimeoutSeconds(1), KILL_STALL_MIN_SECONDS);
  assert.equal(normalizeKillStallTimeoutSeconds(99999), KILL_STALL_MAX_SECONDS);
});

test('configuração expõe e persiste o timer sem o texto removido do compartilhamento', () => {
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  const config = fs.readFileSync(path.join(root, 'config.html'), 'utf8');
  assert.match(main, /killStallTimeoutSeconds/);
  assert.match(main, /ipcMain\.handle\('setKillWatchTimeout'/);
  assert.match(preload, /setKillWatchTimeout/);
  assert.match(config, /id="failsafe-minutes"/);
  assert.doesNotMatch(config, /Nunca envia/);
});

test('failsafe só arma depois de observar uma kill', () => {
  const state = createKillWatchState();
  assert.equal(shouldReloadForKillStall(state, 60000), false);
  observeKill(state, 1000);
  assert.equal(shouldReloadForKillStall(state, 900999), false);
  assert.equal(shouldReloadForKillStall(state, 901000), true);
});

test('uma nova kill renova os 15 minutos', () => {
  const state = observeKill(createKillWatchState(), 1000);
  observeKill(state, 25000);
  assert.equal(shouldReloadForKillStall(state, 924999), false);
  assert.equal(shouldReloadForKillStall(state, 925000), true);
});

test('failsafe respeita um intervalo personalizado', () => {
  const state = observeKill(createKillWatchState(), 1000);
  assert.equal(shouldReloadForKillStall(state, 75999, 75000), false);
  assert.equal(shouldReloadForKillStall(state, 76000, 75000), true);
});

test('reload desarma o failsafe para impedir loop infinito', () => {
  const state = observeKill(createKillWatchState(), 1000);
  assert.equal(shouldReloadForKillStall(state, 901000), true);
  assert.equal(shouldReloadForKillStall(state, 241000), false);
  resetKillWatch(state);
  assert.deepEqual(state, { armed: false, lastKillAt: 0 });
});

function recoveryHarness() {
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  let now = 121000;
  const reloaded = [];
  const games = Array.from({ length: 4 }, (_, slot) => ({
    slot, _killWatch: observeKill(createKillWatchState(), 1000),
    view: { webContents: { isDestroyed: () => false, reload: () => reloaded.push({ slot, at: now }) } },
  }));
  const context = vm.createContext({ games, killWatchEnabled: true, killStallTimeoutSeconds: 120, shouldReloadForKillStall,
    Date: { now: () => now }, console: { log() {} }, discordEvent() {} });
  vm.runInContext(source.slice(source.indexOf('const STALL_RECOVERY_STABLE_MS'), source.indexOf('function startKillWatch()')), context);
  return { games, reloaded, context, tick(at) { now = at; vm.runInContext('checkKillStalls()', context); } };
}

test('atualização aplica 15 minutos uma vez e preserva escolhas posteriores', () => {
  for (const seconds of [undefined, 30, 120, 600]) {
    const migrated = readKillWatchSettings({ killStallTimeoutSeconds: seconds });
    assert.equal(migrated.killStallTimeoutSeconds, 900);
    assert.equal(migrated.killWatchEnabled, true);
    assert.deepEqual(readKillWatchSettings({ ...migrated, killStallTimeoutSeconds: 1800, killWatchEnabled: false }),
      { killWatchDefaultsVersion: 1, killStallTimeoutSeconds: 1800, killWatchEnabled: false });
  }
});

test('desligar bloqueia F5 inicial e nova tentativa; religar aguarda nova kill', () => {
  const h = recoveryHarness();
  const handlers = {};
  let saved = 0;
  Object.assign(h.context, { ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    saveSettings: () => saved++, resetKillWatch, createKillWatchState,
    normalizeKillStallTimeoutSeconds, KILL_STALL_MIN_SECONDS, KILL_STALL_MAX_SECONDS });
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  vm.runInContext(source.slice(source.indexOf('function killWatchSettingsPayload()'), source.indexOf('// stats da CAÇADA atual:')), h.context);
  h.tick(121000);
  assert.equal(h.reloaded.length, 1);
  assert.equal(handlers.setKillWatchEnabled(null, false).enabled, false);
  h.tick(1000000);
  assert.equal(h.reloaded.length, 1);
  observeKill(h.games[1]._killWatch, 1001000);
  h.tick(1200000);
  assert.equal(h.reloaded.length, 1);
  assert.equal(handlers.setKillWatchEnabled(null, true).enabled, true);
  h.tick(1300000);
  assert.equal(h.reloaded.length, 1);
  observeKill(h.games[1]._killWatch, 1301000);
  h.tick(1421000);
  assert.equal(h.reloaded.length, 2);
  assert.equal(saved, 2);
});

test('interface converte minutos em segundos e reflete o failsafe desligado', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../config.html'), 'utf8');
  const elements = {};
  const calls = [];
  const context = vm.createContext({ document: { getElementById: id => elements[id] ||= {} },
    P: { setKillWatchTimeout: seconds => { calls.push(seconds); return Promise.resolve({ timeoutSeconds: seconds, enabled: true }); },
      setKillWatchEnabled: enabled => Promise.resolve({ timeoutSeconds: 900, enabled }) },
    savedFeedback() {}, openConfigPanel() {} });
  vm.runInContext(source.slice(source.indexOf("  const failsafe ="), source.indexOf('  // ---- interface (')), context);
  vm.runInContext('renderFailsafe({ timeoutSeconds: 900, enabled: true })', context);
  assert.equal(elements['failsafe-minutes'].value, 15);
  elements['failsafe-minutes'].value = '25';
  elements['failsafe-minutes'].onchange();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [1500]);
  elements['failsafe-enabled'].checked = false;
  elements['failsafe-enabled'].onchange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements['failsafe-minutes'].disabled, true);
  assert.match(elements['failsafe-status'].textContent, /desligado/);
});

test('queda simultânea recarrega uma tela a cada 15 segundos sem desarmar as pendentes', () => {
  const h = recoveryHarness();
  h.tick(121000);
  assert.deepEqual(h.reloaded, [{ slot: 0, at: 121000 }]);
  assert.equal(h.games[1]._killWatch.armed, true);
  h.tick(135999);
  assert.equal(h.reloaded.length, 1);
  h.tick(136000);
  h.tick(151000);
  h.tick(166000);
  assert.deepEqual(h.reloaded.map(x => x.at), [121000, 136000, 151000, 166000]);
  assert.deepEqual(h.reloaded.map(x => x.slot), [0, 1, 2, 3]);
});

test('tela que volta a matar enquanto aguarda não recebe F5 e novas tentativas respeitam o intervalo', () => {
  const h = recoveryHarness();
  h.tick(121000);
  observeKill(h.games[1]._killWatch, 130000);
  h.tick(136000);
  assert.deepEqual(h.reloaded.map(x => x.slot), [0, 2]);
  h.tick(151000);
  h.tick(241000);
  assert.deepEqual(h.reloaded.at(-1), { slot: 0, at: 241000 });
  h.tick(250000);
  assert.equal(h.reloaded.length, 4);
  h.tick(256000);
  assert.deepEqual(h.reloaded.at(-1), { slot: 1, at: 256000 });
});
