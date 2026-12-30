'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCodexService, entryText } = require('../codex-service'), logic = require('../codex-logic');

const bonus = { kind: 'gold', pct: 0.018 };
const CATALOG = { refine: { chances: [0.9, 0.8, 0.7], dustCost: [30, 60, 105] }, collections: [
  { id: 'stone_fire', bonus, entries: [{ id: 'stone_fire.a', kind: 'item', item: 'fire_stone', qty: 100, bonus }] },
  { id: 'expedition_charizard', bonus: { kind: 'resistFire', pct: 0.01 }, entries: [{ id: 'expedition_charizard.a', kind: 'medal', medal: 'medal_charizard_bronze', minLevel: 2, bonus }] },
  { id: 'medal_elem_fire_bronze_shiny_2', bonus, entries: [{ id: 'x.a', kind: 'mon', mon: { species: 'Charizard', essence: 'Raro', acceptedEssences: ['Raro', 'Ultra raro'] }, minLevel: 3, bonus }] },
] };
function world() {
  const commands = [];
  const game = { slot: 1, charName: 'Teste', view: { webContents: {
    isDestroyed: () => false, getURL: () => 'https://jogo.test/',
    executeJavaScript: async (script) => {
      const command = JSON.parse(/\)\((\{.*\}), \(url\) => import\(url\)\)$/s.exec(script)[1]);
      if (command.type === 'describe') return { ok: true, catalog: CATALOG, species: { Charizard: { types: ['fire'], tier: 3 } }, names: { stone_fire: 'Pedras de Fogo' }, bonusNames: { gold: 'Ouro' }, hunts: [{ id: 'charizard', name: 'Charizard', species: ['Charizard'], tier: 'high' }] };
      if (command.type === 'snapshot') return { ok: true, characterId: '7', hunt: 'home', savedTeams: [], box: [{ uid: 1, species: 'Charizard', essence: 'Raro', level: 30, refine: 1 }, { uid: 2, species: 'Charizard', essence: 'Comum', level: 5 }], depot: [], party: [{ uid: 2, hp: 5 }], bag: { stone_dust: 12 }, stash: {}, bagRefined: {}, bagLocks: [], registered: {}, autoSell: { items: [] } };
      commands.push(command); return { ok: true };
    } } } };
  const disk = { value: null }, pushed = [], running = [];
  const create = () => createCodexService({ games: [game], isGameUrl: (url) => url === 'https://jogo.test/', load: () => structuredClone(disk.value), save: (value) => { disk.value = structuredClone(value); }, observed: () => ({}), push: (value) => pushed.push(value), pushRunning: (value) => running.push(value) });
  return { game, commands, disk, pushed, running, create };
}

test('abrir o painel e marcar linhas nunca envia pedido ao jogo', async () => {
  const w = world(), service = w.create();
  await service.open(1); const state = await service.open(1);
  assert.equal(state.ready, true); assert.equal(state.running, false);
  assert.deepEqual(state.lines.map((line) => line.name), ['Pedras de Fogo', 'Expedição do Charizard', 'Medalhas de fogo: bronze shiny (2)']);
  assert.deepEqual(state.lines.map((line) => line.bonus), ['+0,04% Ouro com a linha completa (+0,02% só no final)', '+0,01% Resist. a fogo com a linha completa (+0,01% só no final)', '+0,04% Ouro com a linha completa (+0,02% só no final)']);
  assert.ok(service.toggleLine(1, 'stone_fire', true).lines[0].entries, 'marcar abre o detalhe');
  service.toggleLine(1, 'nao_existe', true);
  await service.tick(); await service.tick();
  assert.deepEqual(w.commands, []); assert.deepEqual(w.disk.value['7'].lines, ['stone_fire']);
  service.dispose();
});

test('sem linha marcada o piloto liga só para registrar o que já tem; com a opção desligada, não liga', async (t) => {
  const w = world(), service = w.create(); t.after(() => service.dispose());
  await service.open(1); await service.open(1);
  assert.equal(service.setOptions(1, { deliverOthers: false }).options.deliverOthers, false);
  assert.equal(service.setRunning(1, true).running, false);
  service.setOptions(1, { deliverOthers: true });
  assert.equal(service.setRunning(1, true).running, true);
  await service.tick(); await service.tick();
  assert.deepEqual([service.payload(1).status, w.commands], ['De olho', []]);
});

test('o painel separa o que o piloto entrega nas desmarcadas do que está guardado para as marcadas', async (t) => {
  const w = world(), service = w.create(), run = w.game.view.webContents.executeJavaScript; t.after(() => service.dispose());
  w.game.view.webContents.executeJavaScript = async (script) => { const value = await run(script); if (value.catalog) value.catalog = { ...CATALOG, collections: [...CATALOG.collections, { id: 'extra', bonus, entries: [{ id: 'extra.a', kind: 'item', item: 'fire_stone', qty: 10, bonus }] }] }; if (value.bag) value.bag.fire_stone = 50; return value; };
  await service.open(1); await service.open(1);
  const line = () => service.payload(1).lines.find((item) => item.id === 'extra');
  assert.deepEqual([line().ready, line().states], [true, ['ready']]);
  service.toggleLine(1, 'stone_fire', true); service.detail('extra');
  assert.deepEqual([line().ready, line().states, line().entries[0].text], [false, ['held'], 'Você tem, mas está guardado para uma linha marcada']);
  service.setOptions(1, { deliverOthers: false }); assert.deepEqual(line().states, ['ready']);
});

test('liga, envia o primeiro passo, avisa a barra e desliga', async () => {
  const w = world(), service = w.create();
  await service.open(1); await service.open(1);
  service.toggleLine(1, 'stone_fire', true);
  assert.equal(service.setRunning(1, true).running, true);
  await service.tick();
  assert.deepEqual(w.commands, [{ type: 'hunt', hunt: 'charizard', characterId: '7' }]);
  assert.equal(service.setRunning(1, false).running, false);
  await service.tick(); await service.tick();
  assert.equal(w.commands.length, 1);
  assert.deepEqual(w.running.map((item) => item.slots), [[1], []]);
  service.dispose();
});

test('linhas e opções voltam depois de reabrir, com o piloto parado', async () => {
  const w = world(), first = w.create();
  await first.open(1); await first.open(1);
  first.toggleLine(1, 'stone_fire', true); first.setOptions(1, { maxLevel: 55, allowShiny: true }); first.setRunning(1, true); first.dispose();
  delete w.game._codex;
  const second = w.create();
  await second.open(1); const state = await second.open(1);
  assert.deepEqual([state.selected, state.options.maxLevel, state.options.allowShiny, state.running], [['stone_fire'], 55, true, false]);
  second.dispose();
});

test('arquivo da versão anterior passa a usar shiny; depois disso, a escolha do jogador vale', async () => {
  const w = world(); w.disk.value = { 7: { lines: ['stone_fire'], options: { allowShiny: false } } };
  const first = w.create(); await first.open(1);
  assert.equal((await first.open(1)).options.allowShiny, true);
  first.setOptions(1, { allowShiny: false }); first.dispose(); delete w.game._codex;
  const second = w.create(); await second.open(1);
  assert.equal((await second.open(1)).options.allowShiny, false); second.dispose();
});

test('ajuste que ficou por devolver é lembrado no disco e devolvido sem abrir o painel', async () => {
  const w = world(); w.disk.value = { 7: { version: 2, lines: ['stone_fire'], options: {}, kept: { items: ['fire_stone'] } } };
  const service = w.create(); await service.tick(); await service.tick();
  assert.deepEqual(w.commands, [{ type: 'setting', key: 'items', items: ['fire_stone'], on: true, characterId: '7' }]);
  service.dispose();
});

test('linha que falta diz onde o piloto vai caçar', async () => {
  const w = world(), service = w.create();
  await service.open(1); await service.open(1);
  assert.match(service.detail('stone_fire').lines[0].entries[0].text, /^Falta: tem 0 de 100 · caça em Charizard/);
  service.dispose();
});

test('detalhe da linha explica o que será usado, a chance e o pó', async () => {
  const w = world(), service = w.create();
  await service.open(1); await service.open(1);
  const line = service.detail('medal_elem_fire_bronze_shiny_2').lines[2];
  assert.equal(line.entries[0].title, 'Charizard Raro ou Ultra raro +3');
  assert.match(line.entries[0].text, /Refinar Charizard Nv\. 30 \+1 até \+3: 56% de chance, até 165 de pó/);
  service.dispose();
});

test('tela em outro site não recebe nada', async () => {
  const w = world(); w.game.view.webContents.getURL = () => 'https://outro.test/';
  const service = w.create(); await service.open(1);
  assert.equal((await service.open(1)).ready, false);
  service.dispose();
});

test('cada linha leva os dados dos filtros: categoria, bônus, estado e favorita do jogo', async (t) => {
  const w = world(), service = w.create();
  t.after(() => service.dispose());
  await service.open(1); const state = await service.open(1);
  assert.deepEqual(state.lines.map((line) => line.category), ['stone', 'loot', 'mon'], 'a última pede um Pokémon, então vale a regra do jogo');
  assert.ok(state.lines.every((line) => line.kinds.length && line.kinds.every((kind) => state.bonusKinds.some((item) => item.id === kind && item.name))));
  assert.ok(state.lines.some((line) => line.kinds.includes('elementResist')), 'resistência por tipo vira um filtro só');
  assert.ok(state.lines.every((line) => typeof line.favorite === 'boolean' && typeof line.complete === 'boolean' && typeof line.started === 'boolean' && typeof line.ready === 'boolean'));
});

test('o painel recebe o que está em andamento e a fila, em palavras', async (t) => {
  const w = world(), service = w.create();
  t.after(() => service.dispose());
  await service.open(1); assert.deepEqual((await service.open(1)).queue, [], 'sem linha marcada');
  service.toggleLine(1, 'medal_elem_fire_bronze_shiny_2', true);
  let state = service.toggleLine(1, 'stone_fire', true);
  assert.deepEqual(state.queue.map((row) => [row.name, row.state, row.text]), [
    ['Pedras de Fogo', 'next', 'Caçar em Charizard: 100× Fire Stone (tem 0 de 100)'],
    ['Medalhas de fogo: bronze shiny (2)', 'stuck', 'Falta Pó de Pedra para refinar (precisa de 60, tem 12).'],
  ]);
  service.setRunning(1, true); await service.tick(); state = service.payload(1);
  assert.deepEqual([state.queue[0].state, state.queue[0].text], ['now', 'Caçando em Charizard: 100× Fire Stone (tem 0 de 100)']);
  assert.ok(state.log.some((item) => item.text === 'Piloto ligado.'));
});

test('nas desmarcadas, o painel diz o que o piloto refina e por que não refina o resto', async (t) => {
  const w = world(), service = w.create(), run = w.game.view.webContents.executeJavaScript; t.after(() => service.dispose());
  const own = { bag: { medal_charizard_bronze: 1, stone_dust: 12 } };
  w.game.view.webContents.executeJavaScript = async (script) => { const value = await run(script); if (value.bag) Object.assign(value, structuredClone(own)); return value; };
  await service.open(1); await service.open(1); service.detail('expedition_charizard');
  const text = async () => { await service.tick(); return service.payload(1).lines.find((line) => line.id === 'expedition_charizard').entries[0].text; };
  assert.equal(await text(), 'Refinar de +0 até +2: 72% de chance, até 90 de pó · espera juntar pó');
  own.bag.stone_dust = 90; assert.equal(await text(), 'Refinar de +0 até +2: 72% de chance, até 90 de pó');
  assert.equal(service.setOptions(1, { refineOthers: 1 }).options.refineOthers, 1); assert.match(await text(), / · passa do limite de \+1 das desmarcadas$/);
  service.setOptions(1, { refineOthers: 0 }); assert.match(await text(), / · o piloto só faz isso em linha marcada$/);
  assert.equal(service.setOptions(1, { refineOthers: 'x' }).options.refineOthers, 10);
  service.detail('medal_elem_fire_bronze_shiny_2'); assert.match(service.payload(1).lines[2].entries[0].text, /^Refinar Charizard.* · o piloto só faz isso em linha marcada$/, 'Pokémon não é refinado');
});

test('nas desmarcadas, o painel diz o que dá para combinar, a chance depois e por que não faz', () => {
  const D = 'medal_charizard_diamond', G = 'medal_charizard_gold', line = (id, medal, minLevel) => ({ id, entries: [{ id: id + '.a', kind: 'medal', medal, minLevel }] });
  const says = (lines, bag, options, marked = []) => {
    const catalog = { refine: { chances: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], dustCost: [30, 60, 105, 150, 225, 300] }, collections: lines };
    const w = { catalog, index: logic.buildIndex(catalog, { Charizard: { types: ['fire'], tier: 3 } }, [], {}, {}), stones: [], itemNames: {} };
    const ctx = logic.prepare(w, { bag, stash: {}, box: [], depot: [], combine: { size: 4, steps: { bronze: 'silver', silver: 'gold', gold: 'diamond' } } }, options);
    const { entry, view } = logic.otherLineViews(ctx, marked).at(-1).entries[0]; return entryText(entry, view, w, ctx);
  };
  const base = 'Dá para combinar: 4 de ouro viram 1 de diamante';
  assert.equal(says([line('a', D)], { [G]: 4 }), base);
  const after = base + '. Depois refina até +4: 30% de chance';
  assert.equal(says([line('a', D, 4)], { [G]: 4, stone_dust: 345 }), after);
  assert.equal(says([line('a', D, 4)], { [G]: 4, stone_dust: 5 }), after + ' · espera juntar pó');
  assert.equal(says([line('a', D, 4)], { [G]: 4, stone_dust: 345 }, { refineOthers: 3 }), after + ' · passa do limite de +3 das desmarcadas');
  assert.match(says([line('a', D, 6)], { [G]: 4, stone_dust: 9999 }), / · chance baixa demais para gastar as medalhas, só faz em linha marcada$/);
  assert.equal(says([line('a', D)], { [G]: 4 }, { combineOthers: false }), base + ' · o piloto só faz isso em linha marcada');
  assert.equal(says([line('m', G, 3), line('a', D)], { [G]: 4 }, {}, ['m']), base + ' · as medalhas estão guardadas para uma linha marcada');
});

test('abrir o painel já tira a marcação do que está completo e guarda isso', async (t) => {
  const w = world(), service = w.create(), run = w.game.view.webContents.executeJavaScript; t.after(() => service.dispose());
  await service.open(1); await service.open(1); service.toggleLine(1, 'stone_fire', true); service.toggleLine(1, 'expedition_charizard', true);
  w.game.view.webContents.executeJavaScript = async (script) => { const value = await run(script); if (value.registered) value.registered = { 'stone_fire.a': 1 }; return value; };
  await service.tick(); const state = service.payload(1), line = state.lines.find((item) => item.id === 'stone_fire');
  assert.deepEqual([state.selected, line.selected, line.complete], [['expedition_charizard'], false, true]);
  assert.deepEqual(w.disk.value['7'].lines, ['expedition_charizard']); assert.deepEqual(w.commands, [], 'sem pedir nada ao jogo');
  assert.equal(state.log[0].text, 'Linha completa, desmarcada: Pedras de Fogo.');
});
