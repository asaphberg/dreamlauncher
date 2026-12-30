'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildIndex, lineQueue, nextStep, refinePlan, prepare, entryView, settingsStep, protectedReason, refusedShinies } = require('../codex-logic');
const { createPilot, CONFIRM_MS, NO_DROP_MS } = require('../codex-pilot');
const { codexBridge, bridgeScript } = require('../codex-bridge');

const REFINE = { chances: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1], dustCost: [30, 60, 105, 150, 225, 300, 450, 600, 900, 1500] };
const bonus = { kind: 'gold', pct: 0.03 };
const CATALOG = { refine: REFINE, collections: [
  { id: 'stone_fire', bonus, entries: [{ id: 'stone_fire.a', kind: 'item', item: 'fire_stone', qty: 100, bonus }, { id: 'stone_fire.b', kind: 'item', item: 'fire_stone', qty: 300, after: 'stone_fire.a', bonus }] },
  { id: 'medal_bugs', bonus, entries: [{ id: 'medal_bugs.caterpie', kind: 'medal', medal: 'medal_caterpie_bronze', minLevel: 2, bonus }] },
  { id: 'medal_gold', bonus, entries: [{ id: 'medal_gold.charizard', kind: 'medal', medal: 'medal_charizard_gold', minLevel: 1, bonus }] },
  { id: 'fam', bonus, entries: [{ id: 'fam.charmander', kind: 'mon', mon: { species: 'Charmander', essence: 'Raro' }, minLevel: 3, bonus }] },
  { id: 'shine', bonus, entries: [{ id: 'shine.a', kind: 'mon', mon: { essence: 'Raro', shiny: true }, minLevel: 1, bonus }] },
  { id: 'reliquary_fire', bonus, entries: [{ id: 'reliquary_fire.charmander', kind: 'item', item: 'red_tail', qty: 2, minLevel: 1, bonus }] },
] };
const SPECIES = {
  Caterpie: { types: ['bug'], tier: 9 }, Charmander: { types: ['fire'], tier: 8, dexLoot: [{ item: 'Fire Stone', chance: 0.075 }] },
  Charizard: { types: ['fire', 'flying'], tier: 3, dexLoot: [{ item: 'Fire Stone', chance: 0.225 }] }, NidoranF: { types: ['poison'], tier: 9 },
};
const HUNTS = [
  { id: 'caterpie', name: 'Caterpie', species: ['Caterpie'], tier: 'low' }, { id: 'charmander', name: 'Charmander', species: ['Charmander'], tier: 'low' },
  { id: 'charizard', name: 'Charizard', species: ['Charizard'], tier: 'high' }, { id: 'charizard_elite', name: 'Charizard Elite', species: ['Charizard'], tier: 'elite', eliteMinLevel: 100 },
  { id: 'nidoran_f', name: 'Nidoran♀', species: ['Nidoran♀'], tier: 'low' }, { id: 'home', name: 'Casa', species: ['Caterpie', 'Charmander'], tier: 'low' },
];
const index = buildIndex(CATALOG, SPECIES, HUNTS, {});
const STONES = ['fire_stone', 'water_stone', 'leaf_stone'];
const TIERS = { Caterpie: 'T10', Charmander: 'T9', Charizard: 'T3', NidoranF: 'T8' };
const world = { catalog: CATALOG, index, shinyTiers: TIERS, stones: STONES };
const FILTER = { protectShiny: { enabled: true }, essence: { enabled: true, minEssence: 'Ultra raro' }, potential: { enabled: false, minPotential: 50 } };
const mon = (uid, extra) => ({ uid, species: 'Charmander', essence: 'Raro', level: 20, refine: 0, potential: 50, sellValue: 10, ...extra });
const state = (extra) => ({ ok: true, characterId: '7', hunt: 'home', busy: null, savedTeams: [], box: [mon(900, { species: 'Caterpie', essence: 'Comum', inParty: true }), mon(901, { species: 'Caterpie', essence: 'Comum', locked: true })],
  depot: [], party: [{ uid: 900, hp: 50 }], bag: {}, stash: {}, bagRefined: {}, bagLocks: [], registered: {}, autoSell: { items: [], filter: null }, pauseWildCatch: false, pauseShinyCatch: false, catchMaxTier: null, rotation: false, breakReceipt: null, monReceipt: null, itemReceipt: null, lastMessage: '', ...extra });
const ONLY_MARKED = { deliverOthers: false };
const step = (lines, extra, options, blocks) => nextStep(world, state(extra), lines, { ...ONLY_MARKED, ...options }, blocks);

// Jogo de mentira: aplica os pedidos como o servidor faria. rolls = resultado de cada refino.
function fakeGame(initial, { rolls = [], drops = {}, answers = true, catalog = CATALOG, trails = [], lag = 0 } = {}) {
  const game = { state: state(initial), calls: [], clock: 0 };
  let receipt = 0, uid = 1;
  const add = (map, key, n) => { map[key] = (map[key] || 0) + n; if (map[key] <= 0) delete map[key]; };
  game.bridge = async (command) => {
    const s = game.state;
    if (command.type === 'describe') return { ok: true, catalog, species: SPECIES, hunts: HUNTS, names: {}, stones: STONES, shinyTiers: TIERS, itemNames: { fire_stone: 'Pedra do Fogo' } };
    if (command.type === 'snapshot' && game.late && --game.late.left < 0) { game.late.settle(); game.late = null; }
    if (command.type === 'snapshot') { const drop = drops[s.hunt]; if (drop) drop(s, () => uid++, add); return structuredClone(s); }
    game.calls.push(command);
    if (!answers) return { ok: true };
    if (command.type === 'hunt') s.hunt = command.hunt;
    if (command.type === 'setting') {
      if (command.key === 'items') s.autoSell.items = command.on ? [...s.autoSell.items, ...command.items] : s.autoSell.items.filter((item) => !command.items.includes(item));
      else if (command.key === 'filter') s.autoSell.filter = command.value; else s[command.key] = command.value;
    }
    if (command.type === 'breakStones') {
      let total = 0;
      for (const [item, n] of Object.entries(command.stones)) { const fromBag = Math.min(n, s.bag[item] || 0); if (fromBag) add(s.bag, item, -fromBag); if (n > fromBag) add(s.stash, item, fromBag - n); total += n; }
      add(s.bag, 'stone_dust', total * 2); s.breakReceipt = { id: ++receipt, stones: total, dust: total * 2 };
    }
    if (command.type === 'withdraw') { const n = Math.min(command.qty, s.stash[command.item] || 0); add(s.stash, command.item, -n); add(s.bag, command.item, n); }
    if (command.type === 'refineMon') { const target = s.box.find((m) => m.uid === command.uid), broke = rolls.shift() === false; add(s.bag, 'stone_dust', -30); if (broke) s.box = s.box.filter((m) => m !== target); else target.refine = command.target; s.monReceipt = { id: ++receipt, uid: command.uid, broke, dust: 30 }; }
    if (command.type === 'refineItem') {
      const broke = rolls.shift() === false; add(s.bag, 'stone_dust', -30); add(s.bag, command.item, -1); if (!broke) add(s.bagRefined, `${command.item}+${command.target}`, 1);
      s.itemReceipt = { id: ++receipt, item: command.item, reached: broke ? 0 : 1, broken: broke ? 1 : 0, dust: 30 };
    }
    if (command.type === 'combineMedals') {
      const [, base, grade] = /^(.*)_(bronze|silver|gold)$/.exec(command.item), to = `${base}_${s.combine.steps[grade]}`;
      const trail = trails.shift() || '1'.repeat(command.groups), used = { 1: 4, 0: 3 };
      const settle = () => { for (const mark of trail) { add(s.bag, command.item, -(used[mark] || 0)); if (mark === '1') add(s.bag, to, 1); } };
      if (lag) game.late = { left: lag, settle }; else settle();
      s.combineReceipt = { id: ++receipt, done: trail.split('1').length - 1, trail };
    }
    if (command.type === 'registerMon') { const target = s.box.find((m) => m.uid === command.uid); s.box = s.box.filter((m) => m !== target); s.registered[command.entryId] = 1 + target.refine; }
    if (command.type === 'registerItem') {
      const entry = catalog.collections.flatMap((c) => c.entries).find((e) => e.id === command.entryId);
      if (entry.kind === 'medal' && !entry.minLevel) add(s.bag, entry.medal, -1);
      else if (entry.kind === 'item' && !entry.minLevel) { const fromBag = Math.min(entry.qty, s.bag[entry.item] || 0); add(s.bag, entry.item, -fromBag); if (entry.qty > fromBag) add(s.stash, entry.item, fromBag - entry.qty); }
      else add(s.bagRefined, `${entry.medal || entry.item}+${entry.minLevel}`, -(entry.qty || 1));
      s.registered[command.entryId] = 1 + (entry.minLevel || 0);
    }
    return { ok: true };
  };
  return game;
}
async function run(game, lines, ticks, options = {}) {
  const saves = [], pilot = createPilot({ bridge: game.bridge, now: () => game.clock, onKept: () => saves.push(structuredClone(pilot.kept)) });
  pilot.lines = lines; pilot.options = { ...ONLY_MARKED, ...options }; pilot.saves = saves;
  await pilot.tick(); pilot.start();
  for (let i = 0; i < ticks && pilot.running; i++) { game.clock += 4000; await pilot.tick(); }
  return pilot;
}
const types = (game) => game.calls.map((call) => call.type);

test('refino multiplica as chances e soma o pó', () => {
  const plan = refinePlan(REFINE, 0, 7);
  assert.ok(Math.abs(plan.chance - 0.018144) < 1e-9);
  assert.equal(plan.dust, 1320);
});

test('stone usa mochila e stash juntos e respeita a ordem dos degraus', () => {
  assert.deepEqual(step(['stone_fire'], { bag: { fire_stone: 40 }, stash: { fire_stone: 60 } }).entryId, 'stone_fire.a');
  const waiting = step(['stone_fire'], { bag: { fire_stone: 40 } });
  assert.equal(waiting.type, 'hunt');
  assert.equal(waiting.hunt, 'charizard', 'vai na espécie com maior chance de soltar a stone');
  assert.equal(step(['stone_fire'], { bag: { fire_stone: 500 }, registered: { 'stone_fire.a': 1 } }).entryId, 'stone_fire.b');
});

test('nunca usa Pokémon do time, trancado, de time salvo, com investimento, shiny ou acima do nível', () => {
  const guards = [{ inParty: true }, { active: true }, { locked: true }, { guildLoanId: 3 }, { stars: 1 }, { workerProfession: 'x' }, { held: 'h' }, { shiny: true }, { boost: 5 }, { tm: 't' }, { level: 101 }];
  for (const guard of guards) assert.equal(step(['fam'], { bag: { stone_dust: 999 }, box: [mon(1, guard), mon(2, { species: 'Caterpie' }), mon(3, { species: 'Caterpie' })] }).type, 'hunt', JSON.stringify(guard));
  assert.equal(step(['fam'], { bag: { stone_dust: 999 }, savedTeams: [1], box: [mon(1), mon(2, { species: 'Caterpie' })] }).type, 'hunt');
  assert.equal(step(['fam'], { bag: { stone_dust: 999 }, box: [mon(1)] }).type, 'hunt', 'único Pokémon próprio');
  assert.equal(step(['fam'], { bag: { stone_dust: 999 }, box: [mon(1, { essence: 'Ultra raro' }), mon(2, { species: 'Caterpie' })] }).type, 'hunt', 'essência mais alta não serve');
});

test('Mega da Torre nunca é usado, e Meganium não é confundido com Mega', () => {
  const req = { essence: 'Raro' }, options = { maxLevel: 100 };
  assert.equal(protectedReason(mon(1, { species: 'torre-beedrill' }), req, options, new Set()), 'é Mega da Torre');
  assert.equal(protectedReason(mon(1, { species: 'Meganium' }), req, options, new Set()), null);
});

test('entre os que servem, entrega o de menor valor e refina o mais adiantado', () => {
  const box = [mon(1, { refine: 3, sellValue: 90 }), mon(2, { refine: 3, sellValue: 5 }), mon(3, { refine: 1 })];
  assert.equal(step(['fam'], { box }).mon.uid, 2);
  assert.equal(step(['fam'], { bag: { stone_dust: 999 }, box: [mon(3, { refine: 1 }), mon(4), mon(5, { refine: 2, level: 60 })] }).mon.uid, 5);
});

test('Pokémon do Depósito só entra com a opção ligada', () => {
  const extra = { box: [mon(2, { species: 'Caterpie' })], depot: [mon(1, { refine: 3 })] };
  assert.equal(step(['fam'], extra).type, 'hunt');
  assert.deepEqual([step(['fam'], extra, { useDepot: true }).type, step(['fam'], extra, { useDepot: true }).mon.uid], ['fromDepot', 1]);
});

test('shiny entra sozinho na linha que pede shiny, e só nela', () => {
  const box = [mon(1, { shiny: true, refine: 1 }), mon(2, { species: 'Caterpie' })];
  assert.equal(step(['shine'], { box }).mon.uid, 1);
  assert.equal(step(['shine'], { box }, { allowShiny: false }).type, 'blocked');
  assert.equal(step(['fam'], { bag: { stone_dust: 999 }, box: [mon(1, { shiny: true, refine: 3 }), mon(2, { species: 'Caterpie' })] }).type, 'hunt', 'linha comum não gasta shiny');
  const ranked = { ...world, shinyTiers: { Charmander: 'T10', Charizard: 'T2' } };
  const both = [mon(1, { species: 'Charizard', shiny: true, refine: 1, sellValue: 1 }), mon(2, { shiny: true, refine: 1, sellValue: 900 })];
  assert.equal(nextStep(ranked, state({ box: both }), ['shine']).mon.uid, 2, 'gasta o shiny de tier mais fraco');
});

test('medalha de ouro só na elite; sem elite, explica', () => {
  assert.equal(step(['medal_gold']).hunt, 'charizard_elite');
  const off = step(['medal_gold'], {}, { allowElite: false });
  assert.equal(off.type, 'blocked'); assert.match(off.reason, /elite/);
});

test('se o ajuste do jogo não pôde ser mudado, explica em vez de caçar à toa', () => {
  assert.match(step(['stone_fire'], { autoSell: { items: ['fire_stone'], filter: null } }).reason, /venda automática/i);
  assert.match(step(['fam'], { autoSell: { items: [], filter: FILTER } }).reason, /venda automática/i);
  assert.match(step(['fam'], { pauseWildCatch: true }).reason, /pausada/);
});

test('item trancado não é gasto', () => {
  assert.notEqual(step(['stone_fire'], { bag: { fire_stone: 500 }, bagLocks: ['fire_stone'] }).type, 'register');
});

test('nome de espécie com símbolo encontra a hunt', () => { assert.equal(index.bySpecies.nidoranf[0].id, 'nidoran_f'); });

test('relíquia refina só o que falta e registra a quantidade pedida', () => {
  const refine = step(['reliquary_fire'], { bag: { red_tail: 5, stone_dust: 999 }, bagRefined: { 'red_tail+1': 1 } });
  assert.deepEqual([refine.type, refine.count, refine.have], ['refineItem', 1, 5]);
  assert.equal(step(['reliquary_fire'], { bagRefined: { 'red_tail+1': 1, 'red_tail+2': 1 } }).type, 'register');
});

test('registro abaixo do alvo ainda conta como aberto', () => {
  const ctx = prepare(world, state({ registered: { 'medal_bugs.caterpie': 2 } }), {});
  assert.notEqual(entryView(ctx, CATALOG.collections[1].entries[0]).status, 'done');
});

test('ciclo completo: refina, quebra, caça de novo, refina, registra e volta para a hunt de antes', async () => {
  const game = fakeGame({ stash: { medal_caterpie_bronze: 1 }, bag: { stone_dust: 500 } }, { rolls: [false, true], drops: { caterpie: (s, _uid, add) => { if (!s.bag.medal_caterpie_bronze && !s.bagRefined['medal_caterpie_bronze+2'] && !s.registered['medal_bugs.caterpie']) add(s.bag, 'medal_caterpie_bronze', 1); } } });
  const pilot = await run(game, ['medal_bugs'], 60);
  assert.deepEqual(types(game), ['withdraw', 'refineItem', 'hunt', 'refineItem', 'registerItem', 'hunt']);
  assert.equal(game.state.hunt, 'home'); assert.equal(pilot.running, false);
  assert.deepEqual([pilot.totals.registered, pilot.totals.broken, pilot.totals.dust], [1, 1, 60]);
});

test('Pokémon que quebra no refino é caçado de novo até completar', async () => {
  const game = fakeGame({ bag: { stone_dust: 5000 } }, { rolls: [false, false, true], drops: { charmander: (s, uid) => { if (!s.registered['fam.charmander'] && !s.box.some((m) => m.species === 'Charmander')) s.box.push(mon(uid())); } } });
  const pilot = await run(game, ['fam'], 80);
  assert.equal(types(game).filter((type) => type === 'refineMon').length, 3);
  assert.ok(game.state.registered['fam.charmander'] >= 4); assert.equal(pilot.totals.broken, 2);
  assert.ok(game.state.box.some((m) => m.uid === 900), 'o time continua lá');
});

test('sem pó suficiente e sem de onde tirar, espera e não refina', async () => {
  const game = fakeGame({ hunt: 'charizard', bag: { medal_caterpie_bronze: 1, stone_dust: 10 } });
  const pilot = await run(game, ['medal_bugs'], 10);
  assert.deepEqual(game.calls, []); assert.equal(pilot.status, 'Caçando'); assert.match(pilot.detail, /Falta Pó de Pedra/);
});

const settle = async (game, pilot, ticks = 12) => { for (let i = 0; i < ticks; i++) { game.clock += 4000; await pilot.tick(); } };

test('tira da venda só o que a linha precisa, desliga a rotação e devolve tudo no fim', async () => {
  const game = fakeGame({ rotation: true, autoSell: { items: ['fire_stone', 'bug_gosme'], filter: null } }, { drops: { charizard: (s, _uid, add) => add(s.bag, 'fire_stone', 100) } });
  const pilot = await run(game, ['stone_fire'], 40);
  assert.equal(pilot.running, false);
  assert.deepEqual(game.calls.slice(0, 3).map((call) => [call.type, call.key, call.items || call.value || call.hunt]), [['setting', 'items', ['fire_stone']], ['setting', 'rotation', undefined], ['hunt', undefined, 'charizard']]);
  assert.equal(game.calls[1].value, false);
  await settle(game, pilot);
  assert.deepEqual(game.state.autoSell.items.sort(), ['bug_gosme', 'fire_stone']); assert.equal(game.state.rotation, true);
  assert.deepEqual(pilot.kept, {}); assert.ok(pilot.log.some((line) => /Pedra do Fogo/.test(line.text)), 'usa o nome do jogo');
});

test('parar o piloto no meio também devolve os ajustes, e o original é salvo antes do pedido', async () => {
  const game = fakeGame({ rotation: true, pauseWildCatch: true, catchMaxTier: 3, autoSell: { items: [], filter: FILTER } });
  const pilot = await run(game, ['fam'], 12);
  assert.equal(pilot.running, true); assert.equal(game.state.hunt, 'charmander');
  assert.deepEqual([game.state.rotation, game.state.pauseWildCatch, game.state.catchMaxTier, game.state.autoSell.filter.essence.minEssence], [false, false, 8, 'Raro']);
  assert.deepEqual(pilot.saves[0], { filter: { original: FILTER, applied: { ...FILTER, essence: { enabled: true, minEssence: 'Raro' } } } });
  pilot.stop('parado'); await settle(game, pilot);
  assert.deepEqual([game.state.rotation, game.state.pauseWildCatch, game.state.catchMaxTier, game.state.autoSell.filter], [true, true, 3, FILTER]);
  assert.deepEqual(pilot.kept, {});
});

test('launcher fechado com o piloto ligado: na volta, devolve sem ligar o piloto', async () => {
  const game = fakeGame({ rotation: false, autoSell: { items: [], filter: null } });
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock, onCharacter: () => { pilot.kept = { items: ['fire_stone'], rotation: { original: true, applied: false } }; } });
  pilot.lines = ['stone_fire']; await settle(game, pilot);
  assert.equal(pilot.running, false); assert.deepEqual(types(game), ['setting', 'setting']);
  assert.deepEqual([game.state.rotation, game.state.autoSell.items, pilot.kept], [true, ['fire_stone'], {}]);
});

test('o que o jogador mudou depois fica como ele deixou', () => {
  const kept = { catchMaxTier: { original: 3, applied: 8 }, items: ['fire_stone'] };
  const back = settingsStep(world, state({ catchMaxTier: 5, autoSell: { items: ['fire_stone'], filter: null } }), [], {}, kept);
  assert.equal(back, null);
});

test('filtro de venda: nunca passa a vender mais do que já vendia', () => {
  const filterFor = (filter, lines = ['fam']) => { const step = settingsStep(world, state({ autoSell: { items: [], filter } }), lines, {}, {}); return step && step.value; };
  assert.equal(filterFor({ ...FILTER, essence: { enabled: true, minEssence: 'Raro' } }), null, 'já não vende Raro');
  assert.equal(filterFor({ ...FILTER, essence: { enabled: false, minEssence: 'Raro' } }), null, 'filtro desligado fica como está');
  const onlyPotential = { ...FILTER, essence: { enabled: false, minEssence: 'Comum' }, potential: { enabled: true, minPotential: 60 } };
  assert.deepEqual(filterFor(onlyPotential), { ...onlyPotential, essence: { enabled: true, minEssence: 'Raro' } });
  assert.equal(filterFor(FILTER, ['shine']), null, 'shiny o jogo nunca vende');
});

test('o filtro de venda segue só a hunt do momento, não as outras linhas marcadas', async () => {
  // Medalha de Charizard primeiro; o Charmander Raro da outra linha não aparece lá.
  const medal = { hunt: 'charizard_elite', autoSell: { items: [], filter: FILTER }, pauseWildCatch: true, catchMaxTier: 3 };
  const game = fakeGame(medal);
  const pilot = await run(game, ['medal_gold', 'fam'], 12, { allowElite: true });
  assert.equal(pilot.status, 'Caçando'); assert.deepEqual(game.calls, [], 'na hunt da medalha não mexe em nada');
  assert.deepEqual(pilot.kept, {});
  // Medalha entregue: baixa o filtro antes de ir para o Charmander.
  game.state.registered['medal_gold.charizard'] = 2;
  await settle(game, pilot);
  assert.equal(game.state.hunt, 'charmander');
  assert.deepEqual(game.calls.map((call) => call.key || call.hunt), ['filter', 'pauseWildCatch', 'catchMaxTier', 'charmander']);
  assert.equal(game.state.autoSell.filter.essence.minEssence, 'Raro');
  // Charmander entregue e outra linha marcada: devolve tudo antes de sair.
  game.state.registered['fam.charmander'] = 4; pilot.lines = ['medal_gold', 'fam', 'medal_bugs']; game.calls.length = 0;
  await settle(game, pilot);
  assert.deepEqual(game.calls.map((call) => call.key || call.hunt), ['filter', 'pauseWildCatch', 'catchMaxTier', 'caterpie']);
  assert.deepEqual([game.state.autoSell.filter, game.state.pauseWildCatch, game.state.catchMaxTier, pilot.kept], [FILTER, true, 3, {}]);
});

test('filtro que já estava baixo por outra linha volta ao original sem trocar de hunt', () => {
  const low = { ...FILTER, essence: { enabled: true, minEssence: 'Raro' } }, kept = { filter: { original: FILTER, applied: low } };
  const at = (hunt, lines = ['medal_gold', 'fam']) => settingsStep(world, state({ hunt, autoSell: { items: [], filter: low } }), lines, { allowElite: true }, kept);
  assert.deepEqual([at('charizard_elite').value, at('charizard_elite').restore, at('charizard_elite').kept], [FILTER, true, {}]);
  assert.equal(at('charmander'), null, 'na hunt do Charmander continua protegendo o Raro');
  assert.equal(at('hunt_que_nao_existe').restore, true, 'mapa desconhecido não segura o filtro');
});

test('uma linha que só depende do filtro não fica de fora, e se ele não mudar o piloto diz por quê', async () => {
  const start = () => ({ hunt: 'caterpie', autoSell: { items: [], filter: FILTER } });
  const game = fakeGame(start());
  await run(game, ['fam'], 6);
  assert.deepEqual(game.calls.map((call) => call.key || call.hunt), ['filter', 'charmander']);
  const stuck = fakeGame(start()), bridge = stuck.bridge;
  stuck.bridge = async (command) => command.type === 'setting' ? { ok: false, reason: 'recusado' } : bridge(command);
  const pilot = await run(stuck, ['fam'], 6);
  assert.equal(pilot.status, 'Esperando'); assert.match(pilot.detail, /venda automática/i); assert.equal(stuck.state.hunt, 'caterpie');
});

test('linha de shiny religa a captura de shiny, sem mexer na de comuns', () => {
  const step = settingsStep(world, state({ pauseWildCatch: true, pauseShinyCatch: true }), ['shine'], {}, {});
  assert.deepEqual([step.key, step.value], ['pauseShinyCatch', false]);
  assert.equal(settingsStep(world, state({ pauseWildCatch: true }), ['shine'], {}, {}), null);
});

test('acabou o pó: quebra as stones que sobram, menos as das linhas marcadas e as trancadas', async () => {
  const game = fakeGame({ hunt: 'charizard', bag: { medal_caterpie_bronze: 1, fire_stone: 40, water_stone: 30, leaf_stone: 9 }, stash: { water_stone: 20, fire_stone: 5 }, bagLocks: ['leaf_stone'] }, { rolls: [true] });
  const pilot = await run(game, ['medal_bugs', 'stone_fire'], 12);
  assert.deepEqual(game.calls[0], { type: 'breakStones', stones: { water_stone: 50 }, characterId: '7' });
  assert.deepEqual(types(game).slice(0, 3), ['breakStones', 'refineItem', 'registerItem']);
  assert.deepEqual([game.state.bag.fire_stone, game.state.stash.fire_stone, game.state.bag.leaf_stone, game.state.stash.water_stone], [40, 5, 9, undefined]);
  assert.ok(pilot.log.some((line) => /Quebrou 50 stones/.test(line.text)));
});

test('com pó suficiente ou no stash, não quebra stone nenhuma', () => {
  const bag = { medal_caterpie_bronze: 1, water_stone: 500 };
  assert.equal(step(['medal_bugs'], { bag: { ...bag, stone_dust: 30 } }).type, 'refineItem');
  assert.deepEqual([step(['medal_bugs'], { bag, stash: { stone_dust: 400 } }).type, step(['medal_bugs'], { bag, stash: { stone_dust: 400 } }).item], ['withdraw', 'stone_dust']);
  assert.equal(step(['medal_bugs'], { bag: { ...bag, stone_dust: 5 }, bagLocks: ['stone_dust'] }).type, 'blocked');
});

test('quebra respeita o teto de 10 mil por pedido', () => {
  const made = step(['medal_bugs'], { bag: { medal_caterpie_bronze: 1, water_stone: 9000, leaf_stone: 4000 } });
  assert.deepEqual([made.stones, made.total], [{ water_stone: 9000, leaf_stone: 1000 }, 10000]);
});

test('sem pó e sem stone sobrando, caça stone que nenhuma linha pediu', () => {
  assert.equal(step(['medal_bugs'], { bag: { medal_caterpie_bronze: 1 } }).hunt, 'charizard');
  assert.equal(step(['medal_bugs', 'stone_fire'], { bag: { medal_caterpie_bronze: 1 } }).entryId, 'stone_fire.a', 'a linha marcada vem antes');
});

test('tabela de origem do jogo manda: item de shiny e item sem origem', () => {
  const extra = { collections: [...CATALOG.collections, { id: 'relic', bonus, entries: [{ id: 'relic.a', kind: 'item', item: 'cyan_tail', qty: 1, minLevel: 2, bonus }] }, { id: 'hazard', bonus, entries: [{ id: 'hazard.a', kind: 'item', item: 'training_essence', qty: 500, bonus }] }], refine: REFINE };
  const other = { ...world, catalog: extra, index: buildIndex(extra, SPECIES, HUNTS, {}, { cyan_tail: ['Charmander*'], fire_stone: ['Charmander'] }) };
  assert.equal(nextStep(other, state(), ['relic']).hunt, 'charmander');
  assert.equal(nextStep(other, state(), ['stone_fire']).hunt, 'charmander', 'a ficha da espécie não passa por cima da tabela');
  assert.match(nextStep(other, state(), ['hazard']).reason, /Hazard/);
});

test('travado sem hunt para escolher, deixa a rotação do jogador ligada', async () => {
  const game = fakeGame({ rotation: true });
  const pilot = await run(game, ['shine'], 6, { allowShiny: false });
  assert.deepEqual(game.calls, []); assert.equal(game.state.rotation, true); assert.equal(pilot.status, 'Esperando');
});

test('trocar de hunt na mão para o piloto', async () => {
  const game = fakeGame({});
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  pilot.lines = ['fam']; await pilot.tick(); pilot.start();
  for (let i = 0; i < 4; i++) { game.clock += 4000; await pilot.tick(); }
  assert.equal(game.state.hunt, 'charmander');
  game.state.hunt = 'home'; game.clock += 4000; await pilot.tick();
  assert.equal(pilot.running, false); assert.match(pilot.detail, /trocou de hunt/); assert.equal(game.state.hunt, 'home');
});

test('sem confirmação do jogo não repete em rajada e para depois de três', async () => {
  const game = fakeGame({ bag: { fire_stone: 500, medal_caterpie_bronze: 1, stone_dust: 999 } }, { answers: false });
  const pilot = await run(game, ['stone_fire', 'medal_bugs', 'fam'], 200);
  assert.equal(pilot.running, false); assert.equal(game.calls.length, 3);
  assert.equal(new Set(game.calls.map((call) => JSON.stringify(call))).size, 3, 'nenhum pedido repetido');
  assert.ok(game.clock >= CONFIRM_MS * 3);
});

test('fonte que não solta o item é trocada', async () => {
  const game = fakeGame({ hunt: 'charizard' });
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  pilot.lines = ['stone_fire']; await pilot.tick(); pilot.start();
  for (let i = 0; i < 3; i++) { game.clock += 4000; await pilot.tick(); }
  assert.deepEqual(game.calls, []);
  game.clock += NO_DROP_MS + 1; await pilot.tick(); await pilot.tick();
  assert.equal(game.state.hunt, 'charmander');
});

test('item raro com uma fonte só continua sendo caçado', async () => {
  const game = fakeGame({ hunt: 'charmander' });
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  pilot.lines = ['reliquary_fire']; await pilot.tick(); pilot.start();
  for (let i = 0; i < 4; i++) { game.clock += NO_DROP_MS + 1; await pilot.tick(); }
  assert.deepEqual(game.calls, []); assert.equal(pilot.status, 'Caçando');
});

test('time derrotado faz o piloto evitar a hunt', async () => {
  const game = fakeGame({});
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  pilot.lines = ['fam']; await pilot.tick(); pilot.start();
  for (let i = 0; i < 3; i++) { game.clock += 4000; await pilot.tick(); }
  assert.equal(game.state.hunt, 'charmander');
  game.state.party = [{ uid: 900, hp: 0 }];
  for (let i = 0; i < 6; i++) { game.clock += 4000; await pilot.tick(); }
  assert.equal(game.state.hunt, 'home'); assert.equal(pilot.running, true);
});

test('ocupado em chefe, troca ou sem ler os times salvos: não faz nada', async () => {
  for (const extra of [{ busy: 'na sala do chefe' }, { savedTeams: null }]) {
    const game = fakeGame({ bag: { fire_stone: 500 }, ...extra });
    await run(game, ['stone_fire'], 5); assert.deepEqual(game.calls, []);
  }
});

test('trocar de personagem para o piloto', async () => {
  const game = fakeGame({});
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  pilot.lines = ['fam']; await pilot.tick(); pilot.start();
  game.state.characterId = '8'; await pilot.tick();
  assert.equal(pilot.running, false); assert.deepEqual(game.calls, []);
});

test('shiny do Depósito: sai o de tier mais fraco, refina e registra', async () => {
  const shinyWorld = { ...world, shinyTiers: { Charmander: 'T5', Charizard: 'T9', Caterpie: 'T10' } };
  const depot = [mon(1, { shiny: true, level: 1 }), mon(2, { species: 'Charizard', shiny: true, level: 30 })];
  const pick = nextStep(shinyWorld, state({ depot: structuredClone(depot) }), ['shine'], { useDepot: true });
  const back = nextStep(shinyWorld, state({ box: [...state().box, ...structuredClone(depot)] , bag: { stone_dust: 500 } }), ['shine'], { useDepot: true });
  assert.deepEqual([pick.type, pick.mon.uid], ['fromDepot', back.mon.uid], 'mesma ordem da mochila');
  const game = fakeGame({ depot: [mon(1, { shiny: true, level: 1 })], bag: { stone_dust: 500 } }), bridge = game.bridge;
  game.bridge = async (command) => {
    if (command.type === 'fromDepot') { const s = game.state, found = s.depot.find((item) => item.uid === command.uid); s.depot = s.depot.filter((item) => item !== found); s.box.push(found); }
    return bridge(command);
  };
  const pilot = await run(game, ['shine'], 12, { useDepot: true });
  assert.deepEqual(game.calls.map((call) => call.type), ['fromDepot', 'refineMon', 'registerMon']);
  assert.equal(game.state.registered['shine.a'], 2); assert.equal(pilot.running, false);
});

test('linha de shiny usa sempre o de pior tier, somando mochila e Depósito', () => {
  const others = state().box, dust = { stone_dust: 999 };
  const bad = mon(1, { shiny: true }), good = mon(2, { species: 'Charizard', shiny: true }), refined = mon(3, { species: 'Charizard', shiny: true, refine: 3 });
  const pick = (box, depot, options = { useDepot: true }) => { const next = nextStep(world, state({ box: [...others, ...box], depot, bag: dust }), ['shine'], options); return [next.type, next.mon && next.mon.uid]; };
  assert.deepEqual(pick([good], [bad]), ['fromDepot', 1], 'o pior está no Depósito e o bom fica na mochila');
  assert.deepEqual(pick([bad], [good]), ['refineMon', 1]);
  assert.deepEqual(pick([bad, refined], []), ['refineMon', 1], 'nem o melhor já refinado passa na frente');
  assert.deepEqual(pick([refined], [bad], {}), ['register', 3], 'com o Depósito desligado, só conta a mochila');
  assert.deepEqual(pick([mon(4, { shiny: true, refine: 1 }), bad], []), ['register', 4], 'no mesmo tier, o mais refinado');
  assert.deepEqual(pick([good], [{ ...bad, locked: true }]), ['refineMon', 2], 'trancado no Depósito não entra');
  assert.deepEqual(pick([{ ...bad, locked: true }, good], []), ['refineMon', 2], 'trancado na mochila não entra');
  assert.equal(pick([{ ...bad, locked: true }], [{ ...good, locked: true }])[0], 'hunt', 'só trancados: vai caçar outro');
  const top = (tier) => { const next = nextStep({ ...world, shinyTiers: { ...TIERS, Charizard: tier } }, state({ box: [...others, good], bag: dust }), ['shine']); return next.type; };
  assert.deepEqual(['T4', 'T3', 'T2', 'T1', 'UR', 'Legend', 'Mitico', 'Novo'].map(top), ['refineMon', 'refineMon', ...Array(6).fill('hunt')], 'acima de T3, ou tier desconhecido, nunca sai sozinho');
  const mixed = nextStep({ ...world, shinyTiers: { ...TIERS, Charizard: 'Mitico', Charmander: 'T3' } }, state({ box: [...others, good, bad], bag: dust }), ['shine']);
  assert.equal(mixed.mon.uid, 1, 'só o T3 pode sair');
  const blind = nextStep({ ...world, shinyTiers: null }, state({ box: [...others, bad], bag: dust }), ['shine']);
  assert.equal(blind.type, 'blocked'); assert.match(blind.reason, /tier/, 'sem ler o tier não gasta nenhum');
});

test('para shiny, caça no pior tier que a linha pede e nunca acima de T3', () => {
  const line = (mon) => ({ ...world, catalog: { ...CATALOG, collections: [{ id: 's', bonus: { kind: 'xp', pct: 1 }, entries: [{ id: 's.a', kind: 'mon', mon: { essence: 'Raro', ...mon }, minLevel: 3, bonus: { kind: 'xp', pct: 1 } }] }] } });
  const go = (tiers, mon, hunt, blocks) => { const next = nextStep({ ...line(mon), shinyTiers: tiers }, state({ hunt }), ['s'], {}, blocks); return [next.type, next.hunt]; };
  const tiers = { Caterpie: 'T8', Charmander: 'T7', NidoranF: 'T5', Charizard: 'UR' };
  assert.deepEqual(go(tiers, { shinyMinTier: 'T7' }, 'charizard'), ['hunt', 'charmander'], 'sai da hunt de tier A e vai para a de T7');
  assert.deepEqual(go(tiers, { shinyMinTier: 'T7' }, 'nidoran_f'), ['hunt', 'charmander'], 'T5 também serve, mas o pior é T7');
  assert.deepEqual(go(tiers, { shinyMinTier: 'T7' }, 'charmander'), ['hunting', 'charmander']);
  assert.deepEqual(go(tiers, { shinyMinTier: 'T7' }, 'charizard', { 'hunt:charmander': 'x' }), ['hunt', 'nidoran_f'], 'sem hunt de T7 aberta, sobe um tier');
  assert.equal(go(tiers, { shinyMinTier: 'T7' }, 'charizard', { 'hunt:charmander': 'x', 'hunt:nidoran_f': 'x' })[0], 'blocked', 'nunca vai para a de tier A');
  const manual = nextStep({ ...line({ shinyMinTier: 'T2' }), shinyTiers: tiers }, state({ box: [...state().box, mon(1, { species: 'Charizard', shiny: true })], bag: { stone_dust: 900 } }), ['s']);
  assert.equal(manual.type, 'blocked'); assert.match(manual.reason, /acima de T3/);
});

test('gasta o Pokémon de pior tier, da mochila ou do Depósito, e guarda o de tipo para a vaga de tipo', () => {
  const line = (...reqs) => ({ ...world, catalog: { ...CATALOG, collections: [{ id: 's', bonus: { kind: 'xp', pct: 1 }, entries: reqs.map((mon, i) => ({ id: 's.' + i, kind: 'mon', mon: { essence: 'Legendary', ...mon }, minLevel: 2, bonus: { kind: 'xp', pct: 1 } })) }] } });
  const own = (uid, species, extra) => mon(uid, { species, essence: 'Legendary', level: 1, ...extra }), others = state().box, bag = { stone_dust: 900 };
  const go = (w, box, depot, options = { useDepot: true }) => { const next = nextStep(w, state({ box: [...others, ...box], depot, bag }), ['s'], options); return [next.type, next.entryId, next.mon && next.mon.uid]; };
  const any = line({}), both = line({}, { type: 'fire' });
  assert.deepEqual(go(any, [own(1, 'Charizard')], [own(2, 'Caterpie')]), ['fromDepot', 's.0', 2], 'o bom da mochila não sai antes do pior do Depósito');
  assert.deepEqual(go(any, [own(1, 'Charizard'), own(2, 'Caterpie')], []), ['refineMon', 's.0', 2]);
  assert.deepEqual(go(any, [own(1, 'Charizard')], [own(2, 'Caterpie')], {}), ['refineMon', 's.0', 1], 'com o Depósito desligado, só a mochila');
  assert.deepEqual(go(any, [own(1, 'Charmander', { refine: 5 }), own(2, 'Charmander', { refine: 2 }), own(3, 'Charmander', { refine: 1 })], []), ['register', 's.0', 2], 'no mesmo tier, entrega o pronto menos refinado');
  assert.deepEqual(go(both, [own(1, 'Charmander')], []), ['refineMon', 's.1', 1], 'o único de fogo fica com a vaga de fogo');
  const first = nextStep(both, state({ box: [...others, own(1, 'Charmander'), own(2, 'Charizard')], bag }), ['s']);
  assert.deepEqual([first.entryId, first.mon.uid], ['s.1', 1]);
  const twice = nextStep({ ...both, catalog: { ...both.catalog, collections: [...both.catalog.collections, { ...any.catalog.collections[0], id: 't', entries: [{ ...any.catalog.collections[0].entries[0], id: 't.0' }] }] } }, state({ box: [...others, own(1, 'Charmander', { refine: 2 })], bag }), ['t', 's']);
  assert.deepEqual([twice.type, twice.entryId], ['register', 's.1'], 'vale também entre linhas marcadas');
});

test('explica por que cada shiny não serve', () => {
  const entry = { id: 's.a', kind: 'mon', mon: { essence: 'Raro', shiny: true, shinyMinTier: 'T7' }, minLevel: 3 }, shiny = (uid, extra) => mon(uid, { shiny: true, ...extra });
  const box = [...state().box, shiny(1, { essence: 'Comum' }), shiny(2, { species: 'Caterpie' }), shiny(3, { locked: true }), shiny(4)], depot = [shiny(5, { species: 'Charizard' }), shiny(6)];
  const why = (options) => Object.fromEntries(refusedShinies(prepare({ ...world, shinyTiers: { ...TIERS, Charmander: 'T7', Charizard: 'UR' } }, state({ box, depot }), options), entry).map((item) => [item.mon.uid, item.reason]));
  assert.deepEqual(why({ useDepot: true, allowShiny: true }), { 1: 'é Comum', 2: 'pior que T7', 3: 'trancado', 5: 'é shiny acima de T3' });
  assert.equal(why({ allowShiny: true })[6], 'o uso do Depósito está desligado');
});

test('refino de shiny que quebra passa para o próximo pior e nunca toca no trancado', async () => {
  const shiny = (uid, extra) => mon(uid, { shiny: true, ...extra });
  const game = fakeGame({ box: [...state().box, shiny(1, { species: 'Charizard' }), shiny(2), shiny(3, { species: 'Caterpie', locked: true }), shiny(4, { species: 'NidoranF' })], bag: { stone_dust: 900 } }, { rolls: [false, true] });
  await run(game, ['shine'], 14);
  assert.deepEqual(game.calls.filter((call) => call.uid !== undefined).map((call) => [call.type, call.uid]), [['refineMon', 2], ['refineMon', 4], ['registerMon', 4]]);
  assert.deepEqual(game.state.box.map((item) => item.uid).filter((uid) => uid < 10), [1, 3], 'o melhor e o trancado continuam lá');
});

test('a ponte acha as funções do jogo pelo formato e recusa outro personagem', async () => {
  const calls = [], record = (name) => (...args) => { calls.push([name, ...args]); return { sent: true }; };
  const store = Object.assign(() => {}, { getState: () => ({ screen: 'game', registerCodex: record('registerCodex'), refineMon: record('refineMon'), refineItem: record('refineItem'), stashWithdraw: record('stashWithdraw'), swapFromDepot: record('swapFromDepot'), setHunt: record('setHunt'), breakEvolutionStones: record('breakEvolutionStones'), setAutoSellItems: record('setAutoSellItems'), setAutoSellFilter: record('setAutoSellFilter'), updateHuntRotation: record('updateHuntRotation'),
    simHuntRotation: { enabled: true }, autoSellItems: ['fire_stone'], autoSellFilter: { ...FILTER, extra: 1 }, stoneBreakReceipt: { id: 4, stones: 2, dust: 5, medals: 0 },
    hunts: HUNTS, hunt: 'home', chat: [], hud: { box: [mon(1)], party: [], bag: { a: 1 }, bagLocks: [] }, progress: { codexRegistered: ['x.a', 'x.b'], codexMedalLevels: { 'x.a': 3 } } }) });
  const character = Object.assign(() => {}, { getState: () => ({ selectedCharacterId: 7 }) });
  const page = { location: { href: 'https://jogo.test/', origin: 'https://jogo.test' }, localStorage: { getItem: () => JSON.stringify([null, { name: 'A', uids: [5] }]) },
    document: { querySelectorAll: (selector) => selector.startsWith('script') ? [{ src: 'https://jogo.test/assets/main.js' }, { src: 'https://fora.test/assets/x.js' }] : [] } };
  const loaded = [], TIERS = { shinyTiers: { Bulbasaur: 'T8' } };
  const load = async (url) => { loaded.push(url); return { a: store, b: character, c: CATALOG, d: { ...SPECIES, Bulbasaur: { types: ['grass'] } }, i: { fire_stone: { kind: 'stone', name: 'Fire Stone' }, bottle_cap: { kind: 'boost', name: 'Cap' } }, g: function tier(name, table = TIERS) { return table.shinyTiers[name] || 'T10'; }, e: { 'codex.collection.base.name': 'Base', 'codex.collection.fam.name': 'Família' } }; };
  const ask = (command) => codexBridge(command, load, page);
  const described = await ask({ type: 'describe' });
  assert.deepEqual([described.names.fam, described.shinyTiers.Bulbasaur, described.shinyTiers.Charizard], ['Família', 'T8', 'T10']);
  const snapshot = await ask({ type: 'snapshot' });
  assert.deepEqual([described.stones, described.itemNames.fire_stone, snapshot.rotation, snapshot.autoSell, snapshot.breakReceipt], [['fire_stone'], 'Fire Stone', true, { items: ['fire_stone'], filter: FILTER }, { id: 4, stones: 2, dust: 5 }]);
  assert.deepEqual([snapshot.registered, snapshot.savedTeams, snapshot.characterId], [{ 'x.a': 4, 'x.b': 1 }, [5], '7']);
  // O registro da torre e o da Praça existem mesmo com o jogador caçando; só contam com subida ou sessão aberta.
  for (const [extra, busy] of [[{ dungeon: null }, null], [{ dungeon: { lk: { floor: 1 } }, magicPlaza: { ph: 'closed' } }, null], [{ dungeon: { cl: '' } }, null],
    [{ dungeon: { cl: 'tower_1' } }, 'na torre'], [{ dungeon: { r: { rl: 2 } } }, 'na torre'], [{ magicPlaza: { ph: 'open' } }, 'na Praça Mágica'], [{ boss: {} }, 'na sala do chefe']]) {
    const base = store.getState; store.getState = () => ({ ...base(), ...extra });
    assert.equal((await ask({ type: 'snapshot' })).busy, busy, JSON.stringify(extra)); store.getState = base;
  }
  assert.equal((await ask({ type: 'refineMon', characterId: '8', uid: 1, from: 0, target: 3 })).reason, 'character');
  assert.deepEqual(calls, []);
  await ask({ type: 'refineMon', characterId: '7', uid: 1, from: 0, target: 3 });
  await ask({ type: 'registerItem', characterId: '7', entryId: 'x.c' });
  await ask({ type: 'breakStones', characterId: '7', stones: { water_stone: 3 } });
  await ask({ type: 'setting', characterId: '7', key: 'items', items: ['fire_stone'], on: false });
  await ask({ type: 'setting', characterId: '7', key: 'rotation', value: false });
  assert.equal((await ask({ type: 'setting', characterId: '7', key: 'outra', value: 1 })).ok, false);
  assert.deepEqual(calls, [['refineMon', 1, 0, 3], ['registerCodex', 'x.c'], ['breakEvolutionStones', { water_stone: 3 }], ['setAutoSellItems', ['fire_stone'], false], ['updateHuntRotation', { enabled: false }]]);
  assert.deepEqual([...new Set(loaded)], ['https://jogo.test/assets/main.js'], 'só carrega arquivos do próprio jogo');
  assert.equal(snapshot.combine, null, 'sem achar a regra no jogo, não combina');
  assert.equal((await ask({ type: 'eval', characterId: '7' })).reason, 'command');
  assert.doesNotThrow(() => new Function('return ' + bridgeScript({ type: 'snapshot' }).replace('import(url)', 'null')));
});

test('bônus: o valor já é porcento e cresce com o refino pedido e o grau da medalha', () => {
  const { entryBonus, lineBonus } = require('../codex-logic');
  const refine = { levelStep: 0.2, tierMult: { bronze: 1, gold: 2.5 }, shinyMult: 1.5 }, xp = (pct) => ({ kind: 'xp', pct });
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  const ice = { id: 'stone_ice', bonus: xp(0.2768), entries: [0.02768, 0.0346, 0.05536, 0.08304].map((pct, i) => ({ id: `i${i}`, kind: 'item', item: 'ice_stone', qty: 1000, bonus: xp(pct) })) };
  near(lineBonus({ refine }, ice).total, 0.47748); near(lineBonus({ refine }, ice).extra, 0.2768);
  const shine = { id: 'shine', bonus: xp(0.4), entries: [0.04, 0.12].map((pct, i) => ({ id: `s${i}`, kind: 'mon', mon: { shiny: true }, minLevel: 3, bonus: xp(pct) })) };
  near(entryBonus({ refine }, shine.entries[0]), 0.064); near(lineBonus({ refine }, shine).total, 0.896);
  near(entryBonus({ refine }, { kind: 'medal', medal: 'medal_charizard_shiny_gold', minLevel: 1, bonus: xp(0.1) }), 0.1 * 2.5 * 1.5 * 1.2);
  assert.equal(lineBonus({ refine, bonusStep: { xp: 0.5 }, collectionCap: { shine: 1.5 } }, shine).cap, 1.5);
  assert.equal(lineBonus({ refine }, shine).cap, null);
});

test('filtros do painel seguem a divisão do jogo', () => {
  const { lineCategory, lineKinds, lineGrades } = require('../codex-logic');
  const item = (id, minLevel) => ({ id, kind: 'item', item: 'x', qty: 1, minLevel, bonus: { kind: 'gold', pct: 1 } });
  const line = (id, entries, kind = 'xp') => ({ id, bonus: { kind, pct: 1 }, entries });
  assert.equal(lineCategory(line('loot_dojo', [item('a')])), 'loot');
  assert.equal(lineCategory(line('expedition_x', [{ id: 'm', kind: 'mon', mon: {}, bonus: { kind: 'hp', pct: 1 } }])), 'loot');
  assert.equal(lineCategory(line('relic_a', [item('a', 3)])), 'relic');
  assert.equal(lineCategory(line('stone_a', [item('a')])), 'stone');
  assert.equal(lineCategory(line('any', [{ id: 'm', kind: 'mon', mon: {}, bonus: { kind: 'hp', pct: 1 } }])), 'mon');
  assert.deepEqual(lineKinds(line('b', [item('a')], 'resistFire')).sort(), ['elementResist', 'gold']);
  assert.deepEqual(lineGrades(line('medal_ladder_x', [{ id: 'q', kind: 'anyMedal', anyMedal: { grade: 'gold', minTier: 3 }, bonus: { kind: 'hp', pct: 1 } }])).sort(), ['gold', 'ladder']);
});

test('linha antiga de medalha continua completa sem o espaço novo do Smeargle', () => {
  const { lineView, normalizeOptions, prepare } = require('../codex-logic');
  const entry = (id) => ({ id, kind: 'item', item: 'x', qty: 5, bonus: { kind: 'gold', pct: 1 } });
  const line = { id: 'medal_old', bonus: { kind: 'gold', pct: 1 }, entries: [entry('medal_old.a'), entry('medal_old.smeargle')] };
  const view = (registered, bag = {}) => lineView(prepare({ catalog: { collections: [line] }, species: {}, shinyTiers: {}, hunts: [], names: {} },
    { box: [], depot: [], party: [], bag, stash: {}, bagRefined: {}, bagLocks: [], registered, savedTeams: [], autoSell: { items: [], filter: null } }, normalizeOptions(null)), line);
  assert.equal(view({}).complete, false); assert.equal(view({}).started, false);
  assert.equal(view({ 'medal_old.a': 1 }).complete, true);
  assert.equal(view({ 'medal_old.a': 1, 'gf.2026-10-15': 1 }).complete, false, 'com o registro do jogo, vale o que ele diz');
  assert.equal(view({ 'medal_old.a': 1, 'gf.2026-10-15': 1, 'gf.medal_old': 1 }).complete, true);
  assert.equal(view({}, { x: 5 }).ready, true); assert.equal(view({}, { x: 4 }).ready, false);
});

// ---- combinar medalhas ----
const RULE = { size: 4, steps: { bronze: 'silver', silver: 'gold', gold: 'diamond' } };
const medalLine = (id, medal, extra) => ({ id, bonus, entries: [{ id: id + '.a', kind: 'medal', medal, bonus, ...extra }] });
const MEDALS = { refine: REFINE, collections: [
  medalLine('dia', 'medal_charizard_diamond'), medalLine('gold', 'medal_charizard_gold'), medalLine('shiny_gold', 'medal_charizard_shiny_gold'), medalLine('dia1', 'medal_charizard_diamond', { minLevel: 1 }),
  { id: 'steps', bonus, entries: [{ id: 'steps.a', kind: 'medal', medal: 'medal_charizard_bronze', bonus }, { id: 'steps.b', kind: 'medal', medal: 'medal_charizard_gold', after: 'steps.a', bonus }] },
  { id: 'any', bonus, entries: [{ id: 'any.a', kind: 'anyMedal', anyMedal: { grade: 'gold', shiny: false, minTier: 9 }, bonus }] },
] };
const medalStep = (lines, extra, blocks, options) => nextStep({ ...world, catalog: MEDALS }, state({ combine: RULE, ...extra }), lines, { ...ONLY_MARKED, ...options }, blocks);
const brief = (made) => made.type === 'combine' ? [made.item, made.to, made.groups] : made.type === 'withdraw' ? ['withdraw', made.item, made.qty] : made.type;
const G = 'medal_charizard_gold', S = 'medal_charizard_silver', B = 'medal_charizard_bronze', D = 'medal_charizard_diamond';

test('combina 4 medalhas iguais na de cima, em cadeia e buscando no stash', () => {
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [G]: 4 } })), [G, D, 1]);
  assert.equal(medalStep(['dia'], { bag: { [G]: 3 } }).type, 'hunt', 'com 3 ainda não dá');
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [G]: 1 }, stash: { [G]: 7 } })), ['withdraw', G, 3], 'tira só o que falta para 4');
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [G]: 3, [S]: 4 } })), [S, G, 1], 'faz a de ouro que falta');
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [G]: 2, [S]: 7, [B]: 4 } })), [B, S, 1]);
  assert.equal(medalStep(['dia'], { bag: { [G]: 2, [S]: 7, [B]: 3 } }).type, 'hunt');
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [B]: 64 } })), [B, S, 10], 'no máximo 10 combinações por pedido');
  assert.equal(medalStep(['dia'], { bag: { [D]: 1, [G]: 9 } }).type, 'register', 'quem já tem não combina');
});

test('não combina trancada, refinada, presa, reservada nem de outro tipo', () => {
  const no = (extra, lines = ['dia']) => assert.equal(medalStep(lines, extra).type, 'hunt', JSON.stringify(extra));
  no({ bag: { [G]: 9 }, bagLocks: [G] }); no({ bag: { [G]: 9 }, bagLocks: [D] });
  no({ bag: { [G]: 3 }, bagRefined: { [G + '+1']: 5 } });
  no({ bag: { [G]: 5 }, bagBound: { [G]: 2 } }); no({ bag: { [G]: 5 }, bagReserved: { [G]: 2 } });
  no({ bag: { medal_charizard_shiny_gold: 9, medal_caterpie_gold: 9 } });
  assert.notEqual(medalStep(['shiny_gold'], { bag: { [S]: 9 } }).type, 'combine');
  assert.deepEqual(brief(medalStep(['shiny_gold'], { bag: { medal_charizard_shiny_silver: 4 } })), ['medal_charizard_shiny_silver', 'medal_charizard_shiny_gold', 1]);
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [G]: 1 }, stash: { [G]: 5 }, bagBound: { [G]: 2 } })), ['withdraw', G, 3], 'presas ficam no stash e fora da conta');
});

test('não gasta a medalha que outra linha marcada pede', () => {
  const done = { 'steps.a': 1 };
  assert.equal(medalStep(['dia', 'gold'], { bag: { [G]: 4 } }).entryId, 'gold.a', 'primeiro entrega a de ouro');
  assert.notEqual(medalStep(['dia', 'gold'], { bag: { [G]: 4 } }, { 'entry:gold.a': 'x' }).type, 'combine');
  assert.deepEqual(brief(medalStep(['dia', 'gold'], { bag: { [G]: 5 } }, { 'entry:gold.a': 'x' })), [G, D, 1]);
  assert.notEqual(medalStep(['dia', 'steps'], { bag: { [G]: 4 } }).type, 'combine', 'nem a do espaço que ainda espera o anterior');
  assert.equal(medalStep(['dia', 'steps'], { bag: { [G]: 4 }, registered: done }).entryId, 'steps.b');
  assert.deepEqual(brief(medalStep(['dia'], { bag: { [G]: 4 } })), [G, D, 1], 'linha não marcada não segura nada');
});

test('só combina quando o jogo garante; fora disso avisa e caça', async () => {
  for (const combine of [null, { size: 4, steps: { bronze: 'silver', silver: 'gold' } }]) {
    const made = medalStep(['dia'], { combine, bag: { [G]: 4 } });
    assert.equal(made.type, 'hunt'); assert.match(made.reason, /não garante 100%/);
  }
  assert.equal(medalStep(['dia'], { combine: null, bag: { [G]: 3 } }).reason, '', 'sem medalhas para isso não há o que avisar');
  const game = fakeGame({ combine: null, bag: { [G]: 4 } }, { catalog: MEDALS }), pilot = await run(game, ['dia'], 20);
  assert.equal(pilot.log.filter((line) => /não garante 100%/.test(line.text)).length, 1, 'avisa uma vez');
  assert.equal(game.calls.some((call) => call.type === 'combineMedals'), false);
});

test('qualquer medalha: combina a da pior espécie que serve', () => {
  assert.deepEqual(brief(medalStep(['any'], { bag: { [S]: 4, medal_caterpie_silver: 4 } })), ['medal_caterpie_silver', 'medal_caterpie_gold', 1]);
});

test('caçando a de diamante, junta as de ouro, combina, refina e entrega', async () => {
  const game = fakeGame({ combine: RULE, bag: { stone_dust: 900 } }, { catalog: MEDALS, rolls: [false, true], drops: { charizard_elite: (s, _uid, add) => { if (!s.registered['dia1.a']) add(s.bag, G, 1); } } });
  const pilot = await run(game, ['dia1'], 40);
  assert.deepEqual(game.calls.filter((call) => !['hunt', 'setting'].includes(call.type)).map((call) => call.type), ['combineMedals', 'refineItem', 'combineMedals', 'refineItem', 'registerItem']);
  assert.ok(game.state.registered['dia1.a']); assert.equal(pilot.running, false);
  assert.ok(pilot.log.some((line) => line.text === 'Combinou 4× Medalha de Charizard (ouro) em 1× Medalha de Charizard (diamante).'), JSON.stringify(pilot.log.map((line) => line.text)));
});

test('a mochila que chega atrasada não faz combinar duas vezes', async () => {
  for (const lag of [1, 2, 4]) {
    const game = fakeGame({ combine: RULE, bag: { [G]: 8 } }, { catalog: MEDALS, lag });
    await run(game, ['dia'], 20);
    assert.equal(game.calls.filter((call) => call.type === 'combineMedals').length, 1, `atraso de ${lag}`);
    assert.equal(game.state.bag[G], 4); assert.ok(game.state.registered['dia.a']);
  }
});

test('se uma combinação falhar, para de combinar até ligar o piloto de novo; se for recusada, tenta mais tarde', async () => {
  const count = (game) => game.calls.filter((call) => call.type === 'combineMedals').length;
  const failed = fakeGame({ combine: RULE, bag: { [G]: 12 } }, { catalog: MEDALS, trails: ['0'] }), pilot = await run(failed, ['dia'], 400);
  assert.equal(count(failed), 1); assert.equal(failed.state.bag[G], 9); assert.equal(pilot.status, 'Caçando');
  assert.ok(pilot.log.some((line) => /Parei de combinar/.test(line.text)));
  pilot.stop('fim'); pilot.start(); for (let i = 0; i < 6; i++) { failed.clock += 4000; await pilot.tick(); }
  assert.equal(count(failed), 2, 'religar tenta de novo');
  const refused = fakeGame({ combine: RULE, bag: { [G]: 4 } }, { catalog: MEDALS, trails: ['l'] });
  await run(refused, ['dia'], 20); assert.equal(count(refused), 1);
  const later = fakeGame({ combine: RULE, bag: { [G]: 4 } }, { catalog: MEDALS, trails: ['l'] });
  await run(later, ['dia'], 400); assert.equal(count(later), 2); assert.ok(later.state.registered['dia.a']);
});

test('a venda automática não leva as medalhas de grau menor que viram a pedida', () => {
  const kept = (combine) => settingsStep({ ...world, catalog: MEDALS }, state({ combine, hunt: 'charizard_elite', autoSell: { items: [G, B, 'medal_charizard_shiny_gold', 'medal_caterpie_gold'], filter: null } }), ['dia'], { allowElite: true }, {});
  assert.deepEqual(kept(RULE).items.sort(), [B, G]); assert.equal(kept(null), null);
});

test('a ponte lê do jogo a chance de combinar e recusa o que não é garantido', async () => {
  const calls = [];
  let rule = { enabled: true, size: 4, medalSteps: [{ from: 'bronze', to: 'silver', chancePct: 100 }, { from: 'silver', to: 'gold', chancePct: 99 }, { from: 'gold', to: 'diamond', chancePct: 100, goldCost: 5 }] };
  const game = { screen: 'game', registerCodex() {}, setHunt() {}, combineMedalsBatch: (items) => { calls.push(items); return { sent: true }; }, medalCombineBatchReceipt: { id: 2, attempts: 1, done: 1, stop: 'done', trail: '1' },
    hunts: HUNTS, hunt: 'home', chat: [], hud: { box: [], party: [], bag: { [B]: 9, [S]: 9, [G]: 9 }, bagLocks: [], bagBound: { [B]: 1 }, bagReserved: { [B]: 2 } }, progress: { codexRegistered: [] } };
  const store = Object.assign(() => {}, { getState: () => game }), character = Object.assign(() => {}, { getState: () => ({ selectedCharacterId: 7 }) });
  // Como no arquivo do jogo: várias consultas de uma linha sobre a mesma variável; só uma é a de combinar.
  const m = {}, r = () => rule, no = () => false;
  function g1() { return no(m); } function g2() { return no(m); } function g3() { return no(m); } function g4() { return no(m); } function g5() { return no(m); }
  function g6() { return no(m); } function g7() { return no(m); } function g8() { return no(m); } function g9() { return no(m); } function g0() { return r(m); }
  function lone() { throw new Error('função desconhecida não pode ser chamada'); }
  const page = { location: { href: 'https://jogo.test/', origin: 'https://jogo.test' }, localStorage: { getItem: () => null }, document: { querySelectorAll: (selector) => selector.startsWith('script') ? [{ src: 'https://jogo.test/assets/main.js' }] : [] } };
  const ask = (command) => codexBridge(command, async () => ({ a: store, b: character, c: CATALOG, d: { Bulbasaur: { types: ['grass'] } }, lone, g1, g2, g3, g4, g5, g6, g7, g8, g9, g0 }), page);
  const snapshot = await ask({ type: 'snapshot' });
  assert.deepEqual([snapshot.combine, snapshot.combineReceipt, snapshot.bagBound, snapshot.bagReserved], [{ size: 4, steps: { bronze: 'silver' } }, { id: 2, done: 1, trail: '1' }, { [B]: 1 }, { [B]: 2 }]);
  const combine = async (item, groups) => (await ask({ type: 'combineMedals', characterId: '7', item, groups })).ok;
  assert.equal(await combine(B, 2), true); assert.deepEqual(calls, [[B, B]]);
  for (const [item, groups] of [[S, 1], [G, 1], [B, 3], [B, 0], [B, 11], [B, 1.5], [D, 1], ['fire_stone', 1]]) assert.equal(await combine(item, groups), false, item + groups);
  game.hud.bagLocks = [B]; assert.equal(await combine(B, 1), false); game.hud.bagLocks = [];
  rule = { ...rule, enabled: false }; assert.equal((await ask({ type: 'snapshot' })).combine, null); assert.equal(await combine(B, 1), false);
  assert.equal(calls.length, 1);
});

test('a fila segue a ordem do piloto: o que já tem, depois uma hunt de cada vez, paradas e completas', () => {
  const lines = ['medal_gold', 'fam', 'reliquary_fire', 'medal_bugs', 'stone_fire'], options = { allowElite: false };
  const extra = { bag: { fire_stone: 100 }, registered: { 'medal_bugs.caterpie': 3 } };
  const rows = lineQueue(world, state(extra), lines, options);
  assert.equal(rows[0].id, 'stone_fire'); assert.equal(rows[0].act.type, 'register');
  assert.equal(rows[1].id, 'fam'); assert.equal(rows[1].hunt.round, 0);
  const at = (id) => rows.find((row) => row.id === id);
  assert.match(at('medal_gold').why, /hunt de elite, que está desligada/);
  assert.deepEqual([rows[4].id, rows[4].left], ['medal_bugs', 0]);
  assert.deepEqual(rows.map((row) => row.id).sort(), [...lines].sort());
  // Sempre começa pela linha que o próximo passo vai fazer.
  assert.equal(nextStep(world, state(extra), lines, options).line, rows[0].id);
});

test('linhas que a mesma hunt atende andam juntas na fila', () => {
  const plan = (hunt) => lineQueue(world, state({ hunt }), ['medal_bugs', 'fam', 'stone_fire'], {}).map((row) => [row.id, row.hunt.round, row.hunt.hunt.id]);
  assert.deepEqual(plan('home'), [['medal_bugs', 0, 'caterpie'], ['fam', 1, 'charmander'], ['stone_fire', 1, 'charmander']]);
  assert.deepEqual(plan('charmander'), [['fam', 0, 'charmander'], ['stone_fire', 0, 'charmander'], ['medal_bugs', 1, 'caterpie']], 'a hunt atual vem antes');
});

test('o piloto diz quais linhas estão em andamento; parado ou esperando, nenhuma', async () => {
  const game = fakeGame({}), pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  await pilot.tick(); await pilot.tick(); pilot.lines = ['fam', 'medal_bugs', 'stone_fire']; pilot.options = { maxLevel: 100 };
  const now = () => pilot.queue().filter((row) => row.now).map((row) => row.id);
  assert.deepEqual(now(), [], 'desligado');
  pilot.start(); await pilot.tick(); assert.deepEqual(now(), ['fam', 'stone_fire'], 'indo para a hunt que serve às duas');
  await pilot.tick(); await pilot.tick(); assert.equal(pilot.status, 'Caçando'); assert.match(pilot.detail, /^Charmander\b/, 'mostra o nome da hunt, não o código');
  assert.deepEqual(now(), ['fam', 'stone_fire']);
  game.state.bag['medal_caterpie_bronze'] = 1; game.state.bag.stone_dust = 500; await pilot.tick();
  assert.deepEqual(pilot.queue().filter((row) => row.acting).map((row) => row.id), ['medal_bugs']);
  assert.deepEqual(now().sort(), ['fam', 'medal_bugs', 'stone_fire'], 'refinar uma não tira da vista as outras, que seguem caçando');
  for (let i = 0; i < 4; i++) await pilot.tick();
  game.state.busy = 'na torre'; for (let i = 0; i < 3; i++) await pilot.tick();
  assert.equal(pilot.status, 'Esperando'); assert.deepEqual(now(), []);
});

// ---- linhas desmarcadas: só o que a pessoa já tem ----
const ON = { deliverOthers: true };
const other = (made) => [made.type, made.entryId, made.other === true];
// O passo depois de já estar na hunt que a linha marcada pede: é aí que as desmarcadas entram.
const arrived = (w, extra, lines, options = ON, blocks = {}) => { const made = nextStep(w, state(extra), lines, options, blocks); return made.type === 'hunt' ? nextStep(w, state({ ...extra, hunt: made.hunt }), lines, options, blocks) : made; };

test('desmarcadas: registra o que já tem pronto, sem caçar nem refinar Pokémon ou relíquia', () => {
  assert.deepEqual(other(step([], { bag: { fire_stone: 60 }, stash: { fire_stone: 40 } }, ON)), ['register', 'stone_fire.a', true], 'mochila e stash juntos');
  assert.deepEqual(other(step([], { bagRefined: { 'medal_caterpie_bronze+2': 1 } }, ON)), ['register', 'medal_bugs.caterpie', true]);
  assert.deepEqual(step([], { box: [...state().box, mon(1, { refine: 0 }), mon(2, { refine: 3, sellValue: 900 })] }, ON).mon.uid, 2, 'pula o que ainda teria de refinar');
  for (const extra of [{}, { bag: { fire_stone: 99 } }, { bag: { medal_caterpie_bronze: 5 } }, { bag: { red_tail: 5, stone_dust: 9999 } }, { bag: { stone_dust: 9999 }, box: [...state().box, mon(1, { refine: 2 })] }, { bag: { fire_stone: 500 }, bagLocks: ['fire_stone'] }, { box: [...state().box, mon(1, { refine: 3, locked: true })] }]) {
    assert.equal(step([], extra, ON).type, 'watch', JSON.stringify(extra));
  }
  assert.equal(step([], { bag: { fire_stone: 500 } }).type, 'idle', 'desligado, fica como era');
});

test('desmarcadas: Depósito, shiny e nível seguem as mesmas opções das marcadas', () => {
  const depot = { depot: [mon(1, { refine: 3 })] }, shiny = { box: [...state().box, mon(1, { shiny: true, refine: 1 })] };
  assert.equal(step([], depot, ON).type, 'watch');
  assert.deepEqual(other(step([], depot, { ...ON, useDepot: true })), ['fromDepot', 'fam.charmander', true]);
  assert.equal(step([], shiny, ON).entryId, 'shine.a'); assert.equal(step([], shiny, { ...ON, allowShiny: false }).type, 'watch');
  assert.equal(step([], { box: [...state().box, mon(1, { species: 'Charizard', shiny: true, refine: 1 })] }, ON).entryId, 'shine.a', 'T3 ainda pode');
  assert.equal(nextStep({ ...world, shinyTiers: { ...TIERS, Charizard: 'T2' } }, state({ box: [...state().box, mon(1, { species: 'Charizard', shiny: true, refine: 1 })] }), [], ON).type, 'watch', 'acima de T3, nunca');
  assert.equal(step([], { box: [...state().box, mon(1, { refine: 3, level: 101 })] }, ON).type, 'watch');
});

const shared = (marked, others) => ({ ...world, catalog: { refine: REFINE, collections: [marked, ...others] } });
const itemLine = (id, item, qty, extra) => ({ id, bonus, entries: [{ id: id + '.a', kind: 'item', item, qty, bonus, ...extra }] });
const monLine = (id, req, minLevel) => ({ id, bonus, entries: [{ id: id + '.a', kind: 'mon', mon: req, minLevel, bonus }] });
test('as marcadas vêm primeiro: o que elas ainda podem usar não vai para as outras', () => {
  const stones = shared(itemLine('mine', 'fire_stone', 100), [itemLine('other', 'fire_stone', 30)]);
  const at = (n) => arrived(stones, { bag: { fire_stone: n } }, ['mine'], ON, { 'entry:mine.a': 'x' });
  assert.notEqual(at(129).type, 'register'); assert.equal(at(130).entryId, 'other.a', 'só a sobra');
  assert.equal(arrived(stones, { bag: { fire_stone: 90 } }, ['mine']).type, 'hunting', 'juntando para a marcada');
  assert.equal(nextStep(stones, state({ bag: { fire_stone: 200 } }), ['mine'], ON).entryId, 'mine.a', 'a marcada entrega primeiro');

  const relics = shared(itemLine('mine', 'red_tail', 1, { minLevel: 3 }), [itemLine('other', 'red_tail', 1)]);
  assert.notEqual(arrived(relics, { bag: { red_tail: 50 } }, ['mine']).type, 'register', 'onde há refino, guarda tudo');
  const mons = shared(monLine('mine', { species: 'Charmander', essence: 'Raro' }, 3), [monLine('other', { essence: 'Raro' })]);
  assert.equal(arrived(mons, { box: [...state().box, mon(1), mon(2)] }, ['mine']).type, 'hunting', 'os reservas do refino também ficam');
  assert.equal(arrived(mons, { box: [...state().box, mon(1), mon(2, { species: 'Charizard' })] }, ['mine']).mon.uid, 2, 'o que a marcada não aceita está livre');
});

test('medalha de grau menor que a marcada vai combinar fica guardada; a que sobra pode ir', () => {
  const go = (extra, lines = ['dia']) => arrived({ ...world, catalog: MEDALS }, { combine: RULE, ...extra }, lines, { allowElite: true, ...ON, refineOthers: 0 }, { combine: 'x' });
  for (const extra of [{ bag: { [G]: 3 } }, { bag: { [G]: 5 }, bagBound: { [G]: 2 } }, { bag: { [G]: 5 }, bagReserved: { [G]: 2 } }, { bag: { [G]: 3 }, bagRefined: { [G + '+1']: 1 } }, { bag: { [B]: 64 } }]) assert.equal(go(extra).type, 'hunting', JSON.stringify(extra));
  assert.deepEqual([go({ bag: { [G]: 5 } }).item, go({ bag: { [G]: 5 } }).other], [G, true]);
  assert.deepEqual(other(go({ bag: { medal_caterpie_gold: 1 } })), ['register', 'any.a', true], 'outra espécie está livre');
  assert.notEqual(go({ bag: { [G]: 20 } }, ['dia1']).type, 'register', 'a marcada pede refino: guarda todas');
  assert.notEqual(go({ bag: { medal_caterpie_silver: 3, [B]: 1 }, registered: { 'steps.a': 1 } }, ['any']).type, 'register');
});

test('o mesmo item em várias desmarcadas: vai para a que pede mais refino, depois a que aceita menos coisa, depois a mais perto de fechar', () => {
  const pick = (others, extra) => nextStep(shared(itemLine('mine', 'x', 1), others), state(extra), [], ON).entryId;
  const box = { box: [...state().box, mon(1, { refine: 5 })] };
  assert.equal(pick([monLine('easy', { species: 'Charmander', essence: 'Raro' }), monLine('hard', { essence: 'Raro' }, 5)], box), 'hard.a');
  assert.equal(pick([monLine('any', { essence: 'Raro' }), monLine('one', { species: 'Charmander', essence: 'Raro' })], box), 'one.a');
  const far = { id: 'far', bonus, entries: [{ id: 'far.a', kind: 'item', item: 'fire_stone', qty: 50, bonus }, { id: 'far.b', kind: 'item', item: 'y', qty: 1, bonus }] };
  assert.equal(pick([far, itemLine('near', 'fire_stone', 50)], { bag: { fire_stone: 60 } }), 'near.a');
});

test('sem linha marcada o piloto fica de olho: registra o que aparecer, não mexe no jogo e deixa trocar de hunt', async () => {
  const game = fakeGame({ rotation: true, autoSell: { items: ['fire_stone'], filter: FILTER } }), pilot = await run(game, [], 5, ON);
  assert.deepEqual([pilot.running, pilot.status, game.calls.length], [true, 'De olho', 0]);
  game.state.hunt = 'charizard'; await settle(game, pilot, 3); assert.equal(pilot.running, true);
  game.state.bag.fire_stone = 420; await settle(game, pilot, 8);
  assert.deepEqual(game.calls.map((call) => [call.type, call.entryId]), [['registerItem', 'stone_fire.a'], ['registerItem', 'stone_fire.b']]);
  assert.match(pilot.log[0].text, /linha desmarcada/); assert.equal(pilot.running, true);
});

test('completou as marcadas: volta para a hunt de antes, devolve os ajustes e segue de olho; marcar outra volta a caçar', async () => {
  const game = fakeGame({ rotation: true, autoSell: { items: ['fire_stone', 'bug_gosme'], filter: null } }, { drops: { charizard: (s, _uid, add) => add(s.bag, 'fire_stone', 100) } });
  const pilot = await run(game, ['stone_fire'], 60, ON);
  assert.deepEqual([pilot.running, pilot.status, game.state.hunt, game.state.rotation], [true, 'De olho', 'home', true]);
  assert.deepEqual(game.state.autoSell.items.sort(), ['bug_gosme', 'fire_stone']); assert.deepEqual(pilot.kept, {});
  assert.equal(pilot.log.filter((line) => /Todas as linhas marcadas estão completas/.test(line.text)).length, 1, 'avisa uma vez');
  game.state.hunt = 'nidoran_f'; await settle(game, pilot, 2); assert.equal(pilot.running, true, 'a hunt é escolha do jogador');
  pilot.lines = ['stone_fire', 'fam']; await settle(game, pilot, 6); assert.equal(game.state.hunt, 'charmander');
  game.state.hunt = 'home'; await settle(game, pilot, 1); assert.equal(pilot.running, false, 'caçando, trocar de hunt ainda para o piloto');
});

test('entrega nas desmarcadas não atrapalha a caça das marcadas', async () => {
  const game = fakeGame({ hunt: 'charmander', bag: { fire_stone: 100, stone_dust: 5000 } }), pilot = await run(game, ['fam'], 6, ON);
  assert.deepEqual([types(game), game.state.hunt, pilot.status], [['registerItem'], 'charmander', 'Caçando']);
});

test('recusa em linha desmarcada não para o piloto, avisa uma vez e dá um tempo', async () => {
  const game = fakeGame({ hunt: 'charmander', bag: { fire_stone: 100 }, bagRefined: { 'medal_caterpie_bronze+2': 1, 'red_tail+1': 2 } }), bridge = game.bridge;
  let tries = 0;
  game.bridge = async (command) => { if (command.type === 'registerItem') { tries++; return { ok: false, reason: 'recusado' }; } return bridge(command); };
  const pilot = await run(game, ['fam'], 60, ON);
  assert.deepEqual([pilot.running, pilot.status, tries], [true, 'Caçando', 3]);
  await settle(game, pilot, 400); assert.equal(pilot.running, true); assert.ok(tries > 3, 'tenta de novo mais tarde');
  assert.equal(pilot.log.filter((line) => /recusado/.test(line.text)).length, 3, 'um aviso por espaço');
});

test('a mochila que chega atrasada não faz oferecer de novo o que já foi entregue', async () => {
  const catalog = { refine: REFINE, collections: [itemLine('mine', 'fire_stone', 100), itemLine('b', 'fire_stone', 30), itemLine('c', 'fire_stone', 30)] };
  const game = fakeGame({}, { catalog }), bridge = game.bridge, news = [];
  let real = 159, refused = 0;   // o que o servidor sabe; a mochila da tela só fica sabendo duas leituras depois
  game.state.bag.fire_stone = real;
  game.bridge = async (command) => {
    if (command.type === 'snapshot') { for (const item of news) item.left--; while (news.length && news[0].left < 0) game.state.bag.fire_stone = news.shift().bag; }
    if (command.type !== 'registerItem') return bridge(command);
    const { qty } = catalog.collections.flatMap((line) => line.entries).find((entry) => entry.id === command.entryId);
    if (real < qty) { refused++; return { ok: true }; }
    real -= qty; game.state.registered[command.entryId] = 1; news.push({ left: 2, bag: real }); return { ok: true };
  };
  const pilot = createPilot({ bridge: game.bridge, now: () => game.clock });
  pilot.lines = ['mine']; pilot.options = ON; await pilot.tick(); pilot.start(); await settle(game, pilot, 25);
  assert.deepEqual([Object.keys(game.state.registered), real, refused], [['mine.a', 'b.a'], 29, 0]);
});

test('desmarcadas: refina a medalha que já tem até o que a linha pede, buscando medalha e pó no stash', () => {
  const M = 'medal_caterpie_bronze', go = (extra, options) => { const made = step([], extra, { ...ON, ...options }); return made.type === 'watch' ? 'watch' : [made.type, made.item, made.qty || made.target, made.other]; };
  assert.deepEqual(go({ bag: { [M]: 5, stone_dust: 90 } }), ['refineItem', M, 2, true]);
  assert.equal(step([], { bag: { [M]: 5, stone_dust: 90 } }, ON).count, 1, 'uma por vez');
  assert.deepEqual(go({ bag: { stone_dust: 90 }, stash: { [M]: 5 } }), ['withdraw', M, 1, true]);
  assert.deepEqual(go({ bag: { [M]: 1, stone_dust: 20 }, stash: { stone_dust: 500 } }), ['withdraw', 'stone_dust', 70, true], 'só o pó que falta');
  assert.equal(go({ bag: { [M]: 5, stone_dust: 89 } }), 'watch', 'sem pó para ir até o fim, espera');
  assert.deepEqual(go({ bag: { stone_dust: 60 }, bagRefined: { [M + '+1']: 1 } }), ['refineItem', M, 2, true], 'a que já está em +1 só precisa do último passo');
  assert.equal(go({ bag: { [M]: 5, stone_dust: 90, fire_stone: 99 } }, { refineOthers: 1 }), 'watch', 'acima do limite escolhido');
  assert.equal(go({ bag: { [M]: 5, stone_dust: 90 } }, { refineOthers: 0 }), 'watch');
  assert.equal(go({ bag: { [M]: 5, stone_dust: 90 }, bagLocks: [M] }), 'watch'); assert.equal(go({ bag: { [M]: 5, stone_dust: 90 }, bagLocks: ['stone_dust'] }), 'watch');
  assert.equal(go({ bag: { [M]: 1, stone_dust: 5, leaf_stone: 9999 } }), 'watch', 'não quebra stone para isso');
});

test('desmarcadas: a medalha de maior chance vem primeiro, e a que já serve é entregue antes de arriscar', () => {
  const lines = [medalLine('hard', 'medal_charizard_gold', { minLevel: 5 }), medalLine('easy', 'medal_caterpie_bronze', { minLevel: 2 }), medalLine('plain', 'medal_caterpie_bronze')];
  const go = (extra) => nextStep({ ...world, catalog: { refine: REFINE, collections: lines } }, state(extra), [], ON);
  assert.equal(go({ bag: { medal_charizard_gold: 1, medal_caterpie_bronze: 1, stone_dust: 9999 } }).entryId, 'plain.a', 'sem refino, entrega já');
  assert.equal(go({ bag: { medal_charizard_gold: 1, medal_caterpie_bronze: 1, stone_dust: 9999 }, registered: { 'plain.a': 1 } }).entryId, 'easy.a');
  assert.equal(go({ bag: { medal_charizard_gold: 1, stone_dust: 9999 } }).entryId, 'hard.a');
});

test('o refino das desmarcadas não usa medalha nem pó das marcadas', () => {
  const near = { hunt: 'charmander', box: state().box };   // a marcada pede Charmander +3: 195 de pó por tentativa
  assert.equal(step(['fam'], { ...near, bag: { medal_caterpie_bronze: 1, stone_dust: 284 } }, ON).type, 'hunting');
  assert.deepEqual(other(step(['fam'], { ...near, bag: { medal_caterpie_bronze: 1, stone_dust: 285 } }, ON)), ['refineItem', 'medal_bugs.caterpie', true]);
  const w = { ...world, catalog: { refine: REFINE, collections: [medalLine('dia', D), medalLine('g3', G, { minLevel: 3 })] } };
  const go = (extra) => { const made = arrived(w, { combine: RULE, ...extra }, ['dia'], ON, { combine: 'x' }); return made.type === 'refineItem' ? made.from : made.type; };
  assert.equal(go({ bag: { [G]: 4, stone_dust: 9999 } }), 'hunting', 'as 4 vão virar a de diamante');
  assert.equal(go({ bag: { [G]: 5, stone_dust: 9999 } }), 0, 'a quinta sobra');
  assert.equal(go({ bag: { [G]: 5, stone_dust: 9999 }, bagBound: { [G]: 1 } }), 'hunting', 'presa não combina, então não é sobra');
  assert.equal(go({ bag: { [G]: 3, stone_dust: 9999 }, bagRefined: { [G + '+1']: 1 } }), 1, 'a já refinada não combina: está livre');
  const twin = { ...world, catalog: { refine: REFINE, collections: [medalLine('mine', G, { minLevel: 5 }), medalLine('g3', G, { minLevel: 3 })] } };
  assert.equal(arrived(twin, { bag: { [G]: 9, stone_dust: 9999 } }, ['mine']).entryId, 'mine.a');
  assert.notEqual(arrived(twin, { bag: { [G]: 9, stone_dust: 9999 } }, ['mine'], ON, { 'entry:mine.a': 'x' }).type, 'refineItem', 'mesmo parada, a marcada guarda as dela');
});

test('desmarcadas: quebrou, tenta com a próxima medalha; chegou no nível, registra', async () => {
  const game = fakeGame({ bag: { medal_caterpie_bronze: 3, stone_dust: 200 } }, { rolls: [false, true] }), pilot = await run(game, [], 20, ON);
  assert.deepEqual(types(game), ['refineItem', 'refineItem', 'registerItem']);
  assert.deepEqual([game.state.bag.medal_caterpie_bronze, pilot.running, pilot.status, pilot.totals.broken], [1, true, 'De olho', 1]);
  assert.equal(pilot.log.filter((line) => /quebraram.*Era para uma linha desmarcada/.test(line.text)).length, 2);
});

test('antes de cuidar das desmarcadas, protege o que a marcada pede e já vai para a hunt dela', async () => {
  const bag = { leaf_stone: 0, medal_caterpie_bronze: 1, stone_dust: 90 }, sell = { items: ['fire_stone'], filter: null };
  const away = fakeGame({ bag: { ...bag }, autoSell: { ...sell } }); await run(away, ['stone_fire'], 14, ON);
  assert.deepEqual(types(away), ['setting', 'hunt', 'refineItem', 'registerItem']);
  const there = fakeGame({ hunt: 'charizard', bag: { ...bag }, autoSell: { ...sell } }); await run(there, ['stone_fire'], 14, ON);
  assert.deepEqual(types(there), ['setting', 'refineItem', 'registerItem']);
});

test('faltou pó para a marcada: as stones que completam uma desmarcada são entregues antes de quebrar o resto', async () => {
  const game = fakeGame({ hunt: 'caterpie', bag: { medal_caterpie_bronze: 1, stone_dust: 10, fire_stone: 130 } }); await run(game, ['medal_bugs'], 10, ON);
  assert.deepEqual(types(game).slice(0, 3), ['registerItem', 'breakStones', 'refineItem']); assert.equal(game.calls[0].entryId, 'stone_fire.a');
  assert.deepEqual(game.calls[1].stones, { fire_stone: 30 });
});

const only = (...lines) => ({ ...world, catalog: { refine: REFINE, collections: lines } });
test('desmarcadas: junta as medalhas de grau menor quando a linha pede a de cima', () => {
  const go = (extra, options, blocks) => { const made = nextStep(only(medalLine('dia', D)), state({ combine: RULE, ...extra }), [], { ...ON, ...options }, blocks); return made.type === 'watch' ? 'watch' : [...[].concat(brief(made)), made.other]; };
  assert.deepEqual(go({ bag: { [G]: 4 } }), [G, D, 1, true]);
  assert.deepEqual(go({ bag: { [G]: 1 }, stash: { [G]: 7 } }), ['withdraw', G, 3, true], 'tira do stash só o que falta');
  assert.deepEqual(go({ bag: { [B]: 64 } }), [B, S, 10, true], 'em cadeia, até 10 por pedido');
  assert.deepEqual(go({ bag: { [G]: 3, [S]: 4 } }), [S, G, 1, true]);
  for (const extra of [{ bag: { [G]: 3 } }, { bag: { [G]: 4 }, bagLocks: [G] }, { bag: { [G]: 4 }, bagLocks: [D] }, { bag: { [G]: 4 }, bagBound: { [G]: 1 } }, { bag: { [G]: 4 }, bagReserved: { [G]: 1 } }, { bag: { [G]: 3 }, bagRefined: { [G + '+1']: 1 } }, { bag: { [G]: 4 }, combine: null }]) assert.equal(go(extra), 'watch', JSON.stringify(extra));
  assert.equal(go({ bag: { [G]: 4 } }, { combineOthers: false }), 'watch', 'dá para desligar'); assert.equal(go({ bag: { [G]: 4 } }, {}, { combine: 'x' }), 'watch');
  const ladder = { id: 'steps', bonus, entries: [{ id: 'steps.a', kind: 'medal', medal: S, bonus }, { id: 'steps.b', kind: 'medal', medal: D, after: 'steps.a', bonus }] };
  assert.equal(nextStep(only(ladder), state({ combine: RULE, bag: { [G]: 4 } }), [], ON).type, 'watch', 'o degrau que ainda espera o anterior');
  const any = { id: 'any', bonus, entries: [{ id: 'any.a', kind: 'anyMedal', anyMedal: { grade: 'gold', shiny: false }, bonus }] };
  assert.deepEqual(brief(nextStep(only(any), state({ combine: RULE, bag: { [S]: 4, medal_caterpie_silver: 4 } }), [], ON)), ['medal_caterpie_silver', 'medal_caterpie_gold', 1], 'a da pior espécie');
});

test('desmarcadas: só junta para refinar com pó para ir até o fim, dentro do limite e com chance que valha', () => {
  const go = (minLevel, dust, options) => nextStep(only(medalLine('dia', D, { minLevel })), state({ combine: RULE, bag: { [G]: 4, stone_dust: dust } }), [], { ...ON, ...options }).type;
  assert.deepEqual([go(4, 344), go(4, 345)], ['watch', 'combine']);
  assert.deepEqual([go(4, 9999, { refineOthers: 3 }), go(4, 9999, { refineOthers: 0 }), go(4, 9999, { refineOthers: 4 })], ['watch', 'watch', 'combine']);
  assert.deepEqual([go(5, 9999), go(6, 9999)], ['combine', 'watch'], '15% ainda vale; 6% não');
});

test('desmarcadas: junta primeiro onde o registro é certo; no empate, usa a que já existe e o grau mais barato', () => {
  const go = (lines, bag) => { const made = nextStep(only(...lines), state({ combine: RULE, bag: { stone_dust: 9999, ...bag } }), [], ON); return [made.type, made.entryId]; };
  const C = 'medal_caterpie_silver';
  assert.deepEqual(go([medalLine('r', C, { minLevel: 1 }), medalLine('dia', D)], { [C]: 1, [G]: 4 }), ['combine', 'dia.a']);
  assert.deepEqual(go([medalLine('dia', D, { minLevel: 1 }), medalLine('r', C, { minLevel: 1 })], { [C]: 1, [G]: 4 }), ['refineItem', 'r.a']);
  assert.deepEqual(go([medalLine('dia', D), medalLine('s', C)], { medal_caterpie_bronze: 4, [G]: 4 }), ['combine', 's.a']);
});

test('juntar nas desmarcadas não usa o que as marcadas ainda podem usar', () => {
  const go = (marked, bag, extra, blocks = {}) => { const made = arrived(only(marked, medalLine('dia', D)), { combine: RULE, bag, ...extra }, [marked.id], { ...ON, allowElite: true }, blocks); return made.other ? brief(made) : made.type; };
  const plain = medalLine('mine', G), hard = medalLine('mine', G, { minLevel: 3 }), wait = { 'entry:mine.a': 'x' };
  assert.notDeepEqual(go(plain, { [G]: 4 }, {}, wait), [G, D, 1]); assert.deepEqual(go(plain, { [G]: 5 }, {}, wait), [G, D, 1], 'a quinta fica para a marcada');
  assert.equal(Array.isArray(go(hard, { [G]: 40 }, {}, wait)), false, 'a marcada refina: guarda todas'); assert.equal(Array.isArray(go(hard, { [S]: 160, [B]: 640 }, {}, wait)), false, 'e as de grau menor');
  assert.deepEqual(go(medalLine('mine', 'medal_caterpie_gold', { minLevel: 3 }), { [G]: 4 }), [G, D, 1], 'outra espécie está livre');
  const any = { id: 'any', bonus, entries: [{ id: 'any.a', kind: 'anyMedal', anyMedal: { grade: 'diamond', shiny: false }, bonus }] };
  const loose = (bag) => { const made = arrived(only(hard, any), { combine: RULE, bag }, ['mine'], { ...ON, allowElite: true }, wait); return made.other ? brief(made) : made.type; };
  assert.equal(Array.isArray(loose({ [G]: 8 })), false, 'nem para o espaço de qualquer medalha'); assert.deepEqual(loose({ [G]: 8, medal_caterpie_gold: 4 }), ['medal_caterpie_gold', 'medal_caterpie_diamond', 1]);
});

test('desmarcadas: junta, refina e registra; se quebrar, junta de novo enquanto der', async () => {
  const catalog = { refine: REFINE, collections: [medalLine('dia', D, { minLevel: 1 })] };
  const game = fakeGame({ combine: RULE, bag: { [G]: 9, stone_dust: 500 } }, { catalog, rolls: [false, true] }), pilot = await run(game, [], 30, ON);
  assert.deepEqual(types(game), ['combineMedals', 'refineItem', 'combineMedals', 'refineItem', 'registerItem']);
  assert.deepEqual([game.state.bag[G], pilot.running, pilot.status], [1, true, 'De olho']);
  assert.equal(pilot.log.filter((line) => /^Combinou 4× .*Era para uma linha desmarcada\.$/.test(line.text)).length, 2);
});

test('combinação que falha ou é recusada em uma desmarcada não se repete nem para o piloto', async () => {
  const catalog = { refine: REFINE, collections: [medalLine('dia', D)] }, asked = (game) => game.calls.filter((call) => call.type === 'combineMedals').length;
  const failed = fakeGame({ combine: RULE, bag: { [G]: 12 } }, { catalog, trails: ['0'] }), first = await run(failed, [], 400, ON);
  assert.deepEqual([asked(failed), first.running], [1, true]); assert.ok(first.log.some((line) => /Uma combinação falhou/.test(line.text)));
  const mute = fakeGame({ combine: RULE, bag: { [G]: 12 } }, { catalog, answers: false }), second = await run(mute, [], 60, ON);
  assert.equal(second.running, true); assert.ok(asked(mute) <= 2, String(asked(mute)));
});

test('linha completa se desmarca sozinha, com o piloto ligado ou não, e as outras continuam', async () => {
  const catalog = { refine: REFINE, collections: [itemLine('one', 'fire_stone', 100), medalLine('two', 'medal_caterpie_bronze', { minLevel: 2 }), CATALOG.collections.find((line) => line.id === 'fam')] };
  const open = async (registered, lines, extra) => {
    const game = fakeGame({ registered, ...extra }, { catalog }), saves = [], pilot = createPilot({ bridge: game.bridge, now: () => game.clock, onLines: () => saves.push([...pilot.lines]), lineLabel: (id) => id.toUpperCase() });
    await settle(game, pilot, 1); pilot.lines = lines; pilot.options = { ...ON }; return { game, pilot, saves };
  };
  const off = await open({ 'one.a': 1, 'two.a': 3 }, ['one', 'fam', 'two']); await settle(off.game, off.pilot, 3);
  assert.deepEqual([off.pilot.lines, off.saves, off.game.calls, off.pilot.running], [['fam'], [['fam']], [], false]);
  assert.deepEqual(off.pilot.log.map((line) => line.text), ['Linhas completas, desmarcadas: ONE, TWO.']);
  const low = await open({ 'two.a': 2 }, ['two']); await settle(low.game, low.pilot, 3); assert.deepEqual(low.pilot.lines, ['two'], 'registrada em +1, mas pede +2');
  const on = await open({}, ['one', 'fam'], { bag: { fire_stone: 100 } }); on.pilot.start(); await settle(on.game, on.pilot, 8);
  assert.deepEqual([on.pilot.lines, on.pilot.running, on.pilot.status, on.game.state.hunt], [['fam'], true, 'Caçando', 'charmander']);
  assert.ok(on.pilot.log.some((line) => line.text === 'Linha completa, desmarcada: ONE.'));
});

test('desmarcar sozinha não muda o fim: volta para a hunt de antes, avisa e para se só houver marcadas', async () => {
  const drops = { charizard: (s, _uid, add) => add(s.bag, 'fire_stone', 100) };
  const game = fakeGame({}, { drops }), pilot = await run(game, ['stone_fire'], 30);
  assert.deepEqual([pilot.lines, pilot.running, game.state.hunt, pilot.detail], [[], false, 'home', 'Todas as linhas marcadas estão completas.']);
  const other = fakeGame({}), hand = await run(other, ['fam'], 4, ON); hand.lines = []; await settle(other, hand, 6);
  assert.deepEqual([hand.running, hand.status], [true, 'De olho']); assert.equal(hand.log.some((line) => /estão completas/.test(line.text)), false, 'quem desmarcou foi a pessoa');
});
