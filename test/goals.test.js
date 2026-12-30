'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { boostPlan, buildWorld, fighterFor, goalStep, huntFor, normalizeConfig, protectedItems, settingStep, taskRows } = require('../goals-logic');
const { createGoalPilot, CONFIRM_MS, STUCK_MS, SWITCH_REST_MS } = require('../goals-pilot');
const { createGoalsService } = require('../goals-service');
const { createCodexService } = require('../codex-service');
const { createPilotLock } = require('../pilot-lock');
const { codexBridge } = require('../codex-bridge');

const drop = (item, chance) => ({ item, chance });
const SPECIES = {
  Bulbasaur: { num: 1, types: ['grass', 'poison'] },
  Charizard: { num: 6, types: ['fire', 'flying'], dexLoot: [drop('Fire Wing', 5), drop('Fire Stone', 0.3)] },
  Vulpix: { num: 37, types: ['fire'], dexLoot: [drop('Fire Stone', 0.1)] },
  Arcanine: { num: 59, types: ['fire'], dexLoot: [drop('Giant Piece Of Fur', 5), drop('Fire Stone', 0.2)] },
  Ponyta: { num: 77, types: ['fire'] },
  Flareon: { num: 136, types: ['fire'], dexLoot: [drop('Blaze Tail', 5)] },
  Magmar: { num: 126, types: ['fire'], dexLoot: [drop('Magma Foot', 5)] },
  Blastoise: { num: 9, types: ['water'] }, Snorlax: { num: 143, types: ['normal'] },
  Houndoom: { num: 229, types: ['dark', 'fire'] }, Umbreon: { num: 197, types: ['dark'] }, Tyranitar: { num: 248, types: ['rock', 'dark'] },
};
const hunt = (id, species, min) => ({ id, name: species, species: [species], min });
const HUNTS = [{ id: 'cidade', name: 'Cidade', type: 'city' }, hunt('bulbasaur', 'Bulbasaur', 1), hunt('vulpix', 'Vulpix', 10), hunt('ponyta', 'Ponyta', 20), hunt('arcanine', 'Arcanine', 70), hunt('charizard', 'Charizard', 80), hunt('flareon', 'Flareon', 60), hunt('magmar', 'Magmar', 60),
  hunt('houndoom', 'Houndoom', 60), hunt('umbreon', 'Umbreon', 60), hunt('tyranitar', 'Tyranitar', 80), { id: 'charizard_elite', name: 'Charizard Elite', species: ['Charizard'], tier: 'elite', eliteMinLevel: 100, min: 100 },
  { id: 'secret_place', name: 'Secret Place', gather: { entry: 120, size: 6, trainer: 80, chance: 1 } }, { id: 'the_garden', name: 'The Garden', gather: { entry: 110, size: 6, trainer: 80, chance: 0.35 } }];
const TASKS = [
  { id: 'fire_vulpix', element: 'fire', target: 'Vulpix', goal: 750, requires: [] },
  { id: 'fire_ponyta', element: 'fire', target: 'Ponyta', goal: 1000, requires: ['fire_vulpix'] },
  { id: 'fire_arcanine', element: 'fire', target: 'Arcanine', goal: 2000, requires: ['fire_ponyta'] },
  { id: 'grass_bulbasaur', element: 'grass', target: 'Bulbasaur', goal: 750, requires: [] },
];
const part = (species, item, mult = 1) => ({ species, item, mult });
const BOOST = {
  max: 50, classPct: { low: 70, t1: 85, a: 100, s: 115, splus: 130 },
  tiers: [{ key: 'novice', from: 0, sureGoldCost: 125000, sure: { item: 225, fragment: 2025, stone: 225 } }, { key: 'elemental', from: 5, sureGoldCost: 250000, sure: { item: 375, fragment: 3900, stone: 525 } }],
  elements: {
    fire: { parts: [part('Charizard', 'fire_wing'), part('Arcanine', 'giant_piece_of_fur'), part('Flareon', 'blaze_tail'), part('Magmar', 'magma_foot')], fragment: 'boost_fragment_universal', stone: 'fire_stone' },
    dark: { parts: [part('Houndoom', 'dark_canine_horns', 2), part('Umbreon', 'dark_ears'), part('Tyranitar', 'tyranitar_tail')], fragment: 'boost_fragment_universal', stone: 'darkness_stone' },
  },
  classes: Object.fromEntries(Object.keys(SPECIES).map((name) => [name, ['low', 'a']])),
};
const SOURCES = { fire_wing: ['Charizard'], giant_piece_of_fur: ['Arcanine'], blaze_tail: ['Flareon'], magma_foot: ['Magmar'], fire_stone: ['Charizard', 'Arcanine', 'Vulpix', 'Bulbasaur*'], dark_canine_horns: ['Houndoom'], dark_ears: ['Umbreon'], tyranitar_tail: ['Tyranitar'], darkness_stone: ['Umbreon'] };
const RAW = { ok: true, species: SPECIES, hunts: HUNTS, tasks: TASKS, stages: { Vulpix: [500, 2500, 5000], Charizard: [500, 2500, 5000], Bulbasaur: [500, 2500, 5000] }, boost: BOOST, pairs: ['Arcanine', 'Charizard', 'Snorlax'].map((species) => ({ species, types: SPECIES[species].types })), itemNames: { boost_fragment_universal: 'Fragmento Universal' } };
const world = () => buildWorld(RAW, {}, SOURCES);

const mon = (uid, species, level, extra = {}) => ({ uid, species, level, hp: 100, active: false, attackType: SPECIES[species].types[0], boost: 0, ...extra });
const state = (extra = {}) => {
  const team = extra.team || [mon(1, 'Snorlax', 90, { active: true }), mon(2, 'Blastoise', 80), mon(3, 'Bulbasaur', 100)];
  return { ok: true, characterId: '7', hunt: 'cidade', busy: null, bag: {}, stash: {}, bagReserved: {}, trainerLevel: 100, rotation: false, autoSell: { items: [], filter: null }, money: 1e9, tasks: {}, bestiary: {}, route: null, lastMessage: '', depot: [], box: team, ...extra, team };
};
const config = (extra) => normalizeConfig(extra);
const done = { progress: 0, completed: 1 };

test('tasks: segue a ordem da corrente e põe na frente quem bate mais forte', () => {
  const w = world(), cfg = config({ tasks: { element: 'fire' } });
  let step = goalStep(w, state(), 'tasks', cfg);
  // Blastoise 80 × 1,75 passa o Snorlax 90 e o Bulbasaur 100, que é resistido.
  assert.deepEqual([step.type, step.hunt, step.goal, step.mon.species, step.need], ['hunt', 'vulpix', 'fire_vulpix', 'Blastoise', 750]);
  step = goalStep(w, state({ hunt: 'vulpix', tasks: { fire_vulpix: { progress: 300, completed: 0 } } }), 'tasks', cfg);
  assert.deepEqual([step.type, step.have], ['switch', 300]);
  const front = [mon(1, 'Snorlax', 90), mon(2, 'Blastoise', 80, { active: true })];
  assert.equal(goalStep(w, state({ hunt: 'vulpix', team: front }), 'tasks', cfg).type, 'hunting');
  assert.equal(goalStep(w, state({ team: front, tasks: { fire_vulpix: done } }), 'tasks', cfg).hunt, 'ponyta');
  assert.equal(goalStep(w, state({ tasks: { fire_vulpix: done, fire_ponyta: done, fire_arcanine: done } }), 'tasks', cfg).type, 'complete');
  assert.equal(goalStep(w, state(), 'tasks', config(null)).reason, 'Escolha o elemento.');
  assert.deepEqual(taskRows(w, state(), 'fire').map((row) => row.open), [true, false, false]);
});

test('quem vai na frente: respeita o nível da hunt, ignora desmaiado e não aposta em fraco demais', () => {
  const w = world(), at = huntFor(w, 'arcanine');
  assert.equal(at.min, 70);
  const pick = (team, blocks) => fighterFor(w, state({ team }), at, blocks);
  assert.equal(pick([mon(1, 'Snorlax', 90), mon(2, 'Blastoise', 60)]).mon.uid, 1, 'abaixo do nível da hunt não entra');
  assert.equal(pick([mon(1, 'Snorlax', 200), mon(2, 'Blastoise', 80)]).mon.uid, 1, 'neutro bem mais forte ganha do super efetivo fraco');
  assert.equal(pick([mon(1, 'Snorlax', 90, { active: true }), mon(2, 'Blastoise', 80, { hp: 0 })]).mon.uid, 1);
  assert.equal(pick([mon(1, 'Snorlax', 90, { active: true }), mon(2, 'Blastoise', 80)], { 'switch:2': 'recusado' }).mon.uid, 1);
  assert.equal(pick([mon(1, 'Snorlax', 90, { atk: 10 }), mon(2, 'Blastoise', 80, { atk: 900 })]).mon.uid, 2, 'com o ataque de todos, usa o ataque');
  assert.equal(pick([mon(1, 'Snorlax', 98, { active: true }), mon(2, 'Snorlax', 100)]).mon.uid, 1, 'quase empatados não ficam revezando');
  assert.equal(pick([mon(1, 'Snorlax', 80, { active: true }), mon(2, 'Snorlax', 100)]).mon.uid, 2);
  assert.equal(pick([mon(1, 'Blastoise', 80, { hp: 0 })]).down, true);
  assert.match(pick([mon(1, 'Blastoise', 50)]).blocked, /nível 70/);
  // O da frente não tem nível para entrar: troca antes de ir.
  const step = goalStep(w, state({ team: [mon(1, 'Snorlax', 5, { active: true }), mon(2, 'Blastoise', 80)] }), 'tasks', config({ tasks: { element: 'fire' } }));
  assert.deepEqual([step.type, step.mon.uid], ['switch', 2]);
});

test('bestiário: por elemento, na ordem da Pokédex, até o último estágio', () => {
  const w = world(), cfg = config({ bestiary: { element: 'fire' } });
  let step = goalStep(w, state(), 'bestiary', cfg);
  assert.deepEqual([step.hunt, step.need], ['charizard', 5000], 'Charizard (6) vem antes de Vulpix (37)');
  step = goalStep(w, state({ bestiary: { Charizard: { kills: 5000 }, Vulpix: { kills: 2600 } } }), 'bestiary', cfg);
  assert.deepEqual([step.hunt, step.have], ['vulpix', 2600]);
  assert.equal(goalStep(w, state(), 'bestiary', cfg, { 'hunt:charizard': 'o time caiu lá' }).hunt, 'vulpix');
  assert.equal(goalStep(w, state({ team: [mon(2, 'Blastoise', 40, { active: true })] }), 'bestiary', cfg).hunt, 'vulpix', 'sem nível para uma, faz a próxima');
  assert.equal(goalStep(w, state({ bestiary: { Charizard: { kills: 5000 }, Vulpix: { kills: 9999 } } }), 'bestiary', cfg).type, 'complete');
});

const TEAM6 = [mon(1, 'Charizard', 130, { active: true }), mon(2, 'Blastoise', 130), mon(3, 'Snorlax', 125), mon(4, 'Bulbasaur', 125), mon(5, 'Vulpix', 125), mon(6, 'Ponyta', 125)];
const boostConfig = (extra) => config({ boost: { uid: 1, target: 6, hunt: 'secret_place', pair: ['Charizard', 'Snorlax'], ...extra } });

test('boost: usa a receita garantida do jogo, com a classe e a faixa certas', () => {
  const w = world(), plan = boostPlan(w, state({ team: TEAM6 }), boostConfig().boost);
  assert.equal(plan.stone, 'boost_stone_fire_novice_low_sure');
  assert.deepEqual(plan.needs.map((need) => [need.kind, need.need]), [['fragment', 1418], ['part', 158], ['part', 158], ['part', 158], ['stone', 158]]);
  assert.equal(plan.gold.need, 87500);
  assert.equal(plan.total.fragment, 1418 * 5 + 2730);
  const shiny = boostPlan(w, state({ team: [mon(1, 'Charizard', 130, { shiny: true, boost: 5 })] }), boostConfig().boost);
  assert.deepEqual([shiny.stone, shiny.needs[0].need], ['boost_stone_fire_elemental_a_sure', 3900]);
  const dark = boostPlan(w, state({ team: [mon(1, 'Umbreon', 130)], bag: { tyranitar_tail: 50 } }), boostConfig().boost);
  assert.deepEqual(dark.parts, ['dark_canine_horns', 'tyranitar_tail'], 'sombrio usa dois materiais que somam três partes');
  assert.deepEqual(dark.needs.slice(1, 3).map((need) => need.need), [315, 158]);
  assert.match(boostPlan(w, state({ team: [mon(1, 'Charizard', 9, { guildLoanId: 3 })] }), boostConfig().boost).problem, /emprestado/);
  assert.match(boostPlan(w, state({ team: [] }), boostConfig().boost).problem, /não está mais/);
});

const FULL = { boost_fragment_universal: 1418, fire_wing: 158, giant_piece_of_fur: 158, blaze_tail: 158, fire_stone: 158 };
test('boost: junta fragmento, material, stone e ouro, fabrica e usa', () => {
  const w = world(), go = (extra, cfg = boostConfig(), blocks) => goalStep(w, state({ team: TEAM6, ...extra }), 'boost', cfg, blocks);
  let step = go({});
  assert.deepEqual([step.type, step.hunt, step.pair], ['gather', 'secret_place', ['Charizard', 'Snorlax']]);
  assert.equal(go({ hunt: 'secret_place', route: ['Snorlax', 'Charizard'] }).type, 'hunting');
  assert.equal(go({ hunt: 'secret_place', route: ['Arcanine', 'Charizard'] }).type, 'gather', 'a dupla mudou no painel: entra de novo com a nova');
  // Sem dupla ou sem time para o Secret Place, adianta os materiais e diz por quê.
  step = go({}, boostConfig({ pair: ['Charizard', ''] }));
  assert.deepEqual([step.kind, step.skipped.length], ['part', 1]); assert.match(step.skipped[0], /dupla/);
  assert.match(go({ team: TEAM6.slice(0, 5) }).skipped[0], /6 Pokémon/);
  step = go({ bag: { ...FULL, blaze_tail: 100 } });
  assert.deepEqual([step.goal, step.hunt, step.have, step.need], ['blaze_tail', 'flareon', 100, 158]);
  assert.deepEqual([go({ bag: { ...FULL, fire_stone: 3 } }).goal, go({ bag: { ...FULL, fire_stone: 3 } }).hunt], ['fire_stone', 'charizard'], 'vai aonde a stone cai mais');
  assert.equal(go({ bag: FULL, money: 100000 }, boostConfig({ reserve: 50000 })).kind, 'gold');
  assert.equal(go({ bag: { ...FULL, fire_stone: 100 }, stash: { fire_stone: 58 }, bagReserved: { fire_stone: 1 } }).goal, 'fire_stone', 'o que o jogo reservou não conta');
  step = go({ bag: { ...FULL, fire_stone: 100 }, stash: { fire_stone: 58 } });
  assert.deepEqual([step.type, step.stone, [...step.materials].sort()], ['craft', 'boost_stone_fire_novice_low_sure', ['blaze_tail', 'fire_wing', 'giant_piece_of_fur']]);
  assert.equal(go({ bag: { boost_stone_fire_novice_low_sure: 1 } }).type, 'apply');
  assert.equal(go({ stash: { boost_stone_fire_novice_low_sure: 1 } }).type, 'withdraw');
  assert.notEqual(go({ bag: { boost_stone_fire_novice_low: 9 } }).type, 'apply', 'a pedra de chance nunca é usada');
  assert.equal(go({ team: [mon(1, 'Charizard', 130, { boost: 6 })] }).type, 'complete');
});

test('ajustes: protege da venda só o que o Boost usa e devolve tudo ao parar', () => {
  const w = world(), s = state({ team: TEAM6, rotation: true, autoSell: { items: ['fire_stone', 'leaf_stone', 'boost_fragment_universal'] } });
  const items = protectedItems(w, s, 'boost', boostConfig());
  let step = settingStep(s, { items }, {});
  assert.deepEqual([step.items, step.on], [['fire_stone', 'boost_fragment_universal'], false]);
  const kept = step.kept; s.autoSell.items = ['leaf_stone'];
  step = settingStep(s, { items }, kept);
  assert.deepEqual([step.key, step.value], ['rotation', false]);
  s.rotation = false;
  assert.equal(settingStep(s, { items }, step.kept), null);
  const back = settingStep(s, null, step.kept);
  assert.deepEqual([back.items, back.on, back.restore], [['fire_stone', 'boost_fragment_universal'], true, true]);
  s.autoSell.items.push(...back.items);
  assert.deepEqual([settingStep(s, null, back.kept).key, settingStep(s, null, back.kept).value], ['rotation', true]);
  assert.equal(protectedItems(w, s, 'tasks', boostConfig()).size, 0);
});

test('configuração: só aceita o que existe', () => {
  const cfg = normalizeConfig({ tasks: { element: 'xx' }, boost: { uid: 'a', target: 999, hunt: 'cidade', pair: ['Charizard', 'Charizard'], reserve: -5 } });
  assert.deepEqual([cfg.tasks.element, cfg.boost.uid, cfg.boost.target, cfg.boost.hunt, cfg.boost.pair, cfg.boost.reserve], [null, null, 50, 'secret_place', ['Charizard', ''], 0]);
});

// ---- piloto: um jogo de mentira que obedece aos pedidos ----
function fakeGame(extra = {}) {
  const game = { state: state(extra), sent: [], deaf: new Set() };
  game.bridge = async (command) => {
    const s = game.state;
    if (command.type === 'describeGoals') return RAW;
    if (command.type === 'snapshot') return JSON.parse(JSON.stringify(s));
    game.sent.push(command);
    if (game.deaf.has(command.type)) return { ok: true };
    if (command.type === 'hunt') { s.hunt = command.hunt; s.route = null; }
    else if (command.type === 'gather') { s.hunt = command.hunt; s.route = command.pair; }
    else if (command.type === 'switch') for (const item of s.team) item.active = item.uid === command.uid;
    else if (command.type === 'setting' && command.key === 'items') s.autoSell.items = command.on ? [...s.autoSell.items, ...command.items] : s.autoSell.items.filter((item) => !command.items.includes(item));
    else if (command.type === 'setting') s[command.key] = command.value;
    else if (command.type === 'craftBoost') s.bag = { [command.stone]: 1 };
    else if (command.type === 'applyBoost') { delete s.bag[command.stone]; s.box.find((item) => item.uid === command.uid).boost++; }
    return { ok: true };
  };
  return game;
}
async function pilotFor(game, cfg, extra = {}) {
  const clock = { now: 1e6 }, pilot = createGoalPilot({ bridge: game.bridge, sources: SOURCES, now: () => clock.now, ...extra });
  const tick = async (times = 1, ms = 4000) => { for (let at = 0; at < times; at++) { clock.now += ms; await pilot.tick(); } };
  await tick(); pilot.config = config(cfg);
  return { pilot, tick, clock };
}
const kinds = (game) => game.sent.map((command) => command.key || command.type);

test('piloto de tasks: ajusta, caça, troca o da frente, segue a corrente e volta para casa', async () => {
  const game = fakeGame({ rotation: true }), { pilot, tick } = await pilotFor(game, { tasks: { element: 'fire' } });
  pilot.start('tasks');
  await tick(7);
  assert.deepEqual(kinds(game), ['rotation', 'hunt', 'switch']);
  assert.deepEqual([pilot.status, game.state.hunt], ['Caçando', 'vulpix']); assert.match(pilot.detail, /^Vulpix: 0 de 750 · na frente: Blastoise/);
  game.state.tasks.fire_vulpix = done; await tick(3);
  assert.equal(game.state.hunt, 'ponyta'); assert.equal(pilot.totals.tasks, 1);
  Object.assign(game.state.tasks, { fire_ponyta: done, fire_arcanine: done }); await tick(1);
  assert.deepEqual([pilot.running, game.state.hunt], [false, 'cidade']);
  assert.equal(pilot.idle(), false, 'ainda deve a rotação');
  await tick(5);
  assert.deepEqual([game.state.rotation, pilot.idle()], [true, true]);
});

test('piloto: para quando a pessoa troca de hunt, mas não quando o time cai', async () => {
  const game = fakeGame(), { pilot, tick } = await pilotFor(game, { tasks: { element: 'fire' } });
  pilot.start('tasks'); await tick(5);
  game.state.hunt = 'bulbasaur'; await tick();
  assert.equal(pilot.running, false); assert.match(pilot.detail, /Você trocou de hunt/);
  game.state.hunt = 'cidade'; pilot.start('tasks'); await tick(5);
  assert.equal(game.state.hunt, 'vulpix');
  for (const item of game.state.team) item.hp = 0;
  await tick(); game.state.hunt = 'cidade'; await tick();
  assert.equal(pilot.running, true); assert.match(pilot.log.find((line) => line.kind === 'warn').text, /O time todo caiu em Vulpix/);
  assert.equal(pilot.status, 'Esperando');
});

test('piloto: hunt que não anda descansa, e troca desfeita pelo jogo não vira briga', async () => {
  const game = fakeGame(), { pilot, tick } = await pilotFor(game, { bestiary: { element: 'fire' } });
  pilot.start('bestiary'); await tick(6);
  assert.equal(game.state.hunt, 'charizard');
  const before = game.sent.length;
  for (const item of game.state.team) item.active = item.uid === 1;
  await tick(3); assert.equal(game.sent.length, before);
  await tick(1, SWITCH_REST_MS); assert.equal(game.sent.at(-1).type, 'switch');
  await tick(2); await tick(1, STUCK_MS + 1000); await tick(3);
  assert.equal(game.state.hunt, 'vulpix', 'dez minutos sem avançar: vai para a próxima espécie');
});

test('piloto de boost: junta, fabrica a garantida e usa até o nível escolhido', async () => {
  const game = fakeGame({ team: TEAM6.map((item) => ({ ...item })), autoSell: { items: ['fire_stone'], filter: null } });
  const { pilot, tick } = await pilotFor(game, { boost: { uid: 1, target: 1, pair: ['Charizard', 'Snorlax'] } });
  pilot.start('boost'); await tick(6);
  assert.deepEqual([game.state.hunt, game.state.route, game.state.autoSell.items], ['secret_place', ['Charizard', 'Snorlax'], []]);
  game.state.bag = { ...FULL }; await tick(6);
  assert.deepEqual(kinds(game).slice(0, 5), ['items', 'gather', 'craftBoost', 'applyBoost', 'hunt']);
  assert.deepEqual([game.state.box[0].boost, pilot.totals.boosts, pilot.running, game.state.hunt], [1, 1, false, 'cidade']);
  await tick(5); assert.deepEqual([game.state.autoSell.items, pilot.idle()], [['fire_stone'], true]);
});

test('piloto: pedido sem confirmação três vezes seguidas para tudo', async () => {
  const game = fakeGame({ team: TEAM6.map((item) => ({ ...item })), bag: { ...FULL } }); game.deaf.add('craftBoost');
  const { pilot, tick } = await pilotFor(game, { boost: { uid: 1, target: 1, pair: ['Charizard', 'Snorlax'] } });
  pilot.start('boost'); await tick(1); await tick(1, CONFIRM_MS + 1);
  assert.equal(game.sent.filter((command) => command.type === 'craftBoost').length, 1);
  await tick(3); assert.equal(pilot.status, 'Esperando', 'não insiste em gastar material sem saber o que houve');
  assert.equal(game.sent.filter((command) => command.type === 'craftBoost').length, 1);
});

test('trocar de modo com o piloto ligado: um para, o outro segue com os mesmos ajustes', async () => {
  const game = fakeGame({ rotation: true }), { pilot, tick } = await pilotFor(game, { tasks: { element: 'fire' }, bestiary: { element: 'grass' } });
  pilot.start('tasks'); await tick(5); pilot.start('bestiary');
  assert.deepEqual([pilot.running, pilot.mode], [true, 'bestiary']); assert.ok(pilot.log.some((line) => line.text === 'O Auto Tasks parou porque você ligou o Auto Bestiário.'));
  await tick(4); assert.equal(game.state.hunt, 'bulbasaur'); assert.equal(game.state.rotation, false);
  pilot.stop('fim'); await tick(5); assert.equal(game.state.rotation, true);
});

// ---- conflito entre pilotos ----
test('trava: o novo espera o antigo devolver, e quem parou nunca espera', () => {
  const lock = createPilotLock(), sides = {}, stopped = [];
  for (const name of ['codex', 'goals']) { sides[name] = { name, label: () => name, on: false, free: true, running: () => sides[name].on, idle: () => sides[name].free, stop: (slot, reason) => { sides[name].on = false; stopped.push([name, slot, reason]); } }; lock.join(sides[name]); }
  Object.assign(sides.codex, { on: true, free: false });
  lock.take('goals', 2, 'Auto Tasks');
  assert.deepEqual([stopped.length, stopped[0][0], stopped[0][1]], [1, 'codex', 2]); assert.match(stopped[0][2], /Você ligou o Auto Tasks/);
  assert.match(lock.waiting('goals', 2, '7'), /devolvendo os ajustes/);
  sides.codex.free = true; assert.equal(lock.waiting('goals', 2, '7'), '');
});

test('conflito real: Codex e pilotos na mesma tela nunca mandam pedidos juntos, nos dois sentidos', async () => {
  const fake = fakeGame({ rotation: true });
  Object.assign(fake.state, { registered: {}, bagRefined: {}, bagLocks: [], savedTeams: [], party: fake.state.team.map(({ uid, hp }) => ({ uid, hp })), pauseWildCatch: false, pauseShinyCatch: false, catchMaxTier: null });
  const CATALOG = { refine: { chances: [], dustCost: [] }, collections: [{ id: 'loot_fogo', entries: [{ id: 'loot_fogo_a', kind: 'item', item: 'fire_stone', qty: 5 }] }] };
  const answer = async (command) => command.type === 'describe' ? { ok: true, catalog: CATALOG, species: SPECIES, names: {}, itemNames: {}, stones: ['fire_stone'], shinyTiers: null, hunts: HUNTS } : fake.bridge(command);
  const page = (slot) => ({ slot, charName: 'A', view: { webContents: { isDestroyed: () => false, getURL: () => 'https://jogo.test/', executeJavaScript: (script) => slot === 2 ? Promise.resolve({ ok: false, reason: 'offline' }) : answer(JSON.parse(/\)\((\{.*\}), \(url\) => import\(url\)\)$/s.exec(script)[1])) } } });
  const games = [page(1), page(2)], lock = createPilotLock(), notices = [], common = { games, isGameUrl: () => true, save: () => {}, observed: () => ({}), push: () => {}, lock };
  const codex = createCodexService({ ...common, load: () => ({ 7: { version: 2, lines: ['loot_fogo'], options: {}, kept: {} } }), pushRunning: (value) => { if (value.stopped) notices.push(value.stopped); } });
  const goals = createGoalsService({ ...common, load: () => ({ 7: { config: { tasks: { element: 'fire' } } } }), pushRunning: (value) => { if (value.stopped) notices.push(value.stopped); } });
  const tick = async (times) => { for (let at = 0; at < times; at++) { await codex.tick(); await goals.tick(); } };
  try {
    await codex.open(1); await codex.open(1); await goals.open(1); await goals.open(1);
    codex.setRunning(1, true); await tick(4);
    assert.equal(fake.state.rotation, false, 'o Codex desligou a rotação');
    assert.equal(goals.setRunning(1, 'boost', true).running, false); assert.equal(codex.payload(1).running, true, 'sem nada configurado, não liga nem derruba o Codex');
    const huntOfCodex = fake.state.hunt;
    const view = goals.setRunning(1, 'tasks', true);
    assert.deepEqual([view.running, codex.payload(1).running], [true, false]); assert.match(notices.at(-1), /Você ligou o Auto Tasks, então o piloto do Codex parou/);
    await goals.tick();
    assert.equal(goals.payload(1).status, 'Esperando'); assert.match(goals.payload(1).detail, /piloto do Codex está terminando/);
    assert.equal(fake.state.hunt, huntOfCodex, 'não mexe em nada enquanto o Codex devolve');
    const from = fake.sent.length; await tick(12);
    // Primeiro a rotação volta (Codex); só depois o Auto Tasks a desliga e vai caçar.
    assert.deepEqual(fake.sent.slice(from).map((command) => command.key ? `${command.key}:${command.value}` : command.type).slice(0, 3), ['rotation:true', 'rotation:false', 'hunt']);
    assert.deepEqual([goals.payload(1).running, fake.state.hunt], [true, 'vulpix']);
    // Agora ao contrário.
    codex.setRunning(1, true);
    assert.deepEqual([goals.payload(1).running, codex.payload(1).running], [false, true]); assert.match(notices.at(-1), /Você ligou o piloto do Codex, então o Auto Tasks parou/);
    await codex.tick(); assert.match(codex.payload(1).detail, /Auto Tasks está terminando/);
    await tick(12); assert.equal(codex.payload(1).running, true); assert.notEqual(codex.payload(1).status, 'Esperando');
    codex.setRunning(1, false); await tick(8);
    assert.equal(fake.state.rotation, true, 'no fim tudo volta a ser como era');
  } finally { codex.dispose(); goals.dispose(); }
});

test('telas diferentes não se atrapalham', async () => {
  const lock = createPilotLock(), stopped = [];
  lock.join({ name: 'codex', label: () => 'Codex', running: (slot) => slot === 1, idle: (slot) => slot !== 1, stop: (slot) => stopped.push(slot) });
  lock.take('goals', 2, 'Autoboost');
  assert.deepEqual([stopped, lock.waiting('goals', 2, '8')], [[], '']);
});

// ---- ponte ----
test('a ponte acha as tabelas dos pilotos, só manda a pedra garantida e usa a dupla e as bolas salvas', async () => {
  const calls = [], record = (name) => (...args) => { calls.push([name, ...args]); return { sent: true }; };
  const inside = { screen: 'game', registerCodex() {}, setHunt: record('setHunt'), switchActive: record('switchActive'), craftBoostStone: record('craft'), applyBoostStone: record('apply'), chat: [], gen2Enabled: false,
    hunts: [{ id: 'abra', name: 'Abra', species: ['Abra'], pool: ['Abra'] }, { id: 'mime_elite', name: 'Mr. Mime Elite', species: ['Mr. Mime'], eliteMinLevel: 100 }, { id: 'secret_place', name: 'Secret Place', routeMode: 'gather' }],
    hud: { box: [{ uid: 1, species: 'Abra', level: 5 }, { uid: 2, species: 'Abra', guildLoanId: 'x' }], party: [{ uid: 1, species: 'Abra', level: 5, hp: 9, active: true, atk: 33 }], bag: {}, money: 50, routeSpeciesA: 'Abra', routeSpeciesB: 'MrMime' },
    progress: { tasks: { psychic_abra: { progress: 3, completed: 0 } }, bestiary: { Abra: { kills: 12, shinyKills: 1 } } } };
  const store = Object.assign(() => {}, { getState: () => inside }), character = Object.assign(() => {}, { getState: () => ({ selectedCharacterId: 7 }) });
  const dex = { Bulbasaur: { num: 1, types: ['grass'] }, Abra: { num: 63, types: ['psychic'] }, MrMime: { num: 122, types: ['psychic'], tier: 1 } }, tiers = Object.fromEntries([['Bulbasaur', 'T8'], ['Abra', 'Legend'], ...Array.from({ length: 101 }, (_, at) => ['X' + at, 'T9'])]);
  const table = { bestiaryTiers: { '': [500, 2500, 5000] } }, qe = dex, Ra = () => ({ min: 10, max: 10 }), gc = () => ({ entryLevel: 120, fragmentChance: 1 });
  const module = { store, character, dex, tiers, tasks: [{ id: 'psychic_abra', element: 'psychic', generation: 1, target: 'Abra', goal: 750, requires: [] }, { id: 'psychic_natu', element: 'psychic', generation: 2, target: 'Natu', goal: 750, requires: ['psychic_abra'] }],
    boost: { max: 50, classPct: { low: 70, t1: 85, s: 115 }, tiers: [{ key: 'novice', from: 0, chancePct: 50, goldCost: 9, sureGoldCost: 3, chance: {}, sure: { item: 1, fragment: 2, stone: 3 } }], elements: { psychic: { parts: [{ species: 'Abra', item: 'colher', mult: 1 }], fragment: 'frag', stone: 'enigma_stone' } } },
    level: function cg(e){const a=void 0;return a!==void 0?{min:a,max:a}:Ra(e.species??e.pool)}, gather: function dg(e){return e?.routeMode==="gather"?gc(e.routeProfile):void 0},
    cls: function P2(i,s,c){const r=s?c.shinyTiers[i]:void 0;return r!==void 0?r==="Mitico"?"splus":r==="Legend"?"s":"low":c.dex[i]?.tier===1?"t1":"low"},
    attack: function tI(e){return e.moveType??qe[e.species]?.types[0]}, stage: function $g(e,a){const r=table.bestiaryTiers[''];let n=0;for(const s of r)if(a>=s)n++;else break;return n} };
  let preset = null;
  const page = { location: { href: 'https://jogo.test/', origin: 'https://jogo.test' }, localStorage: { getItem: (key) => key === 'pokeidle:route-species-preset:v1:7:secret_place' ? JSON.stringify(preset) : null },
    document: { querySelectorAll: (selector) => selector.startsWith('script') ? [{ src: 'https://jogo.test/assets/main.js' }] : [] }, __dreamlauncherCodex: { store, character, catalog: { collections: [], refine: {} }, species: dex, items: { enigma_stone: { kind: 'stone', name: 'Enigma Stone' } }, texts: { 'item.name.frag': 'Fragmento' } } };
  const ask = (command) => codexBridge({ characterId: '7', ...command }, async () => module, page);
  const world = await ask({ type: 'describeGoals' });
  assert.deepEqual([world.hunts[0].min, world.hunts[2].gather.entry, world.tasks.map((task) => task.id), world.stages.Abra], [10, 120, ['psychic_abra'], [500, 2500, 5000]]);
  assert.deepEqual([world.boost.classes.Abra, world.boost.classes.MrMime[0], world.boost.tiers[0], world.itemNames], [['low', 's'], 't1', { key: 'novice', from: 0, sureGoldCost: 3, sure: { item: 1, fragment: 2, stone: 3 } }, { frag: 'Fragmento', enigma_stone: 'Enigma Stone' }]);
  assert.deepEqual(world.pairs, [{ species: 'MrMime', types: ['psychic'] }], 'o nome da hunt vira o nome que o jogo usa na dupla');
  const snap = await ask({ type: 'snapshot', goals: true });
  assert.deepEqual([snap.money, snap.route, snap.team[0].attackType, snap.team[0].atk, snap.tasks.psychic_abra.progress, snap.bestiary.Abra.kills], [50, ['Abra', 'MrMime'], 'psychic', 33, 3, 12]);
  assert.equal((await ask({ type: 'snapshot' })).team, undefined, 'o Codex não recebe o que não usa');
  await ask({ type: 'switch', uid: 1 });
  await ask({ type: 'gather', hunt: 'secret_place', pair: ['Abra', 'MrMime'] });
  preset = { pair: ['Abra', 'MrMime'], balls: { ballA: 'ultra_ball' }, shinyOnly: 'B' };
  await ask({ type: 'gather', hunt: 'secret_place', pair: ['Abra', 'MrMime'] });
  assert.equal((await ask({ type: 'gather', hunt: 'abra', pair: ['Abra', 'MrMime'] })).ok, false);
  assert.equal((await ask({ type: 'gather', hunt: 'secret_place', pair: ['Abra', 'Abra'] })).ok, false);
  await ask({ type: 'craftBoost', stone: 'boost_stone_psychic_novice_low_sure', materials: ['colher'] });
  assert.equal((await ask({ type: 'craftBoost', stone: 'boost_stone_psychic_novice_low', materials: ['colher'] })).ok, false, 'a pedra de chance é recusada');
  await ask({ type: 'applyBoost', stone: 'boost_stone_psychic_novice_low_sure', uid: 1 });
  assert.equal((await ask({ type: 'applyBoost', stone: 'boost_stone_psychic_novice_low_sure', uid: 2 })).ok, false, 'emprestado é recusado');
  assert.equal((await ask({ type: 'switch', uid: 1, characterId: '8' })).reason, 'character');
  assert.deepEqual(calls, [['switchActive', 1], ['setHunt', 'secret_place', { routeSpecies: ['Abra', 'MrMime'] }], ['setHunt', 'secret_place', { routeSpecies: ['Abra', 'MrMime'], routeBalls: { ballA: 'ultra_ball' }, routeShinyOnly: 'B' }],
    ['craft', 'boost_stone_psychic_novice_low_sure', ['colher']], ['apply', 1, 'boost_stone_psychic_novice_low_sure']]);
});
