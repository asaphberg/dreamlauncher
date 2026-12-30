'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const { catalog, itemType, itemTags, evolutionFor, collectorFor } = require('../item-catalog');
const { isRareItem } = require('../rare-items');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8').replace(/\r\n/g, '\n');

test('cada item cai no filtro certo e item desconhecido vai para outros', () => {
  const expected = { shiny_bat_wing: 'evo', purple_fin: 'collector', altarianite: 'collector', fire_stone: 'stone', ultra_ball: 'ball', supreme_potion: 'heal', revive: 'heal', shiny_charm: 'buff',
    guild_xp_potion: 'buff', tm_fire: 'boost', spell_forge_fire_50: 'boost', boost_stone_grass_novice_low: 'boostStone', held_token_t1: 'held', medal_pidgey_bronze: 'medal', profession_raw_fruto: 'profession', straw: 'loot', mewtwo_outfit_a: 'other', item_que_nao_existe: 'other', constructor: 'other' };
  for (const [id, type] of Object.entries(expected)) assert.equal(itemType(id), type, id);
  assert.deepEqual(itemTags('fire_stone'), ['stone', 'codex']);
  assert.deepEqual(itemTags('shiny_bat_wing'), ['evo']);
});

test('os 121 itens de evolução são os mesmos marcados como raros, e nenhum é do Colecionador', () => {
  const ids = Object.keys(catalog.evolution);
  assert.equal(ids.length, 121);
  assert.ok(ids.every(isRareItem));
  assert.ok(ids.every((id) => collectorFor(id) === null));
  assert.equal(collectorFor('purple_fin'), 'Lapras');
});

test('evolução mostra o shiny certo, ignora o normal e só fica pronta no nível pedido', () => {
  assert.equal(evolutionFor('straw'), null);
  assert.deepEqual(evolutionFor('shiny_bat_wing'), { to: 'Crobat', ready: false, from: [{ species: 'Golbat', level: 70, have: 0, best: null, depot: false, ready: false }] });
  const golbat = (level, extra) => ({ species: 'Golbat', shiny: true, level, ...extra });
  assert.equal(evolutionFor('shiny_bat_wing', [golbat(90, { shiny: false })]).from[0].have, 0);
  assert.equal(evolutionFor('shiny_bat_wing', [golbat(69)]).ready, false);
  const view = evolutionFor('shiny_bat_wing', [golbat(12), golbat(95, { depot: true }), golbat(70)]).from[0];
  assert.deepEqual([view.have, view.best, view.depot, view.ready], [3, 70, false, true], 'prefere quem está na mochila e já tem o nível');
  assert.deepEqual(evolutionFor('aquatic_long_tail').from.map((option) => option.species), ['Eevee']);
});

test('filtros da Bolsa separam lugar e tipo, e somam as contas', () => {
  const context = vm.createContext({ bagSlot: 'all', bagSort: '', bagData: { accounts: [1, 2] }, esc: String, bagItemName: (id) => id });
  vm.runInContext(app.slice(app.indexOf('  function groupBagItems('), app.indexOf('  function renderBags(')) + '\nthis.types = BAG_TYPES;', context);
  const item = (itemId, bag, stash, pokes) => ({ itemId, bag, stash, count: bag + stash, tags: itemTags(itemId), evolution: evolutionFor(itemId, pokes), collector: collectorFor(itemId), sources: [] });
  const rows = context.groupBagItems([
    { slot: 1, ready: true, name: 'A', items: [item('shiny_bat_wing', 1, 0), item('fire_stone', 5, 7)] },
    { slot: 2, ready: true, name: 'B', items: [item('shiny_bat_wing', 0, 2, [{ species: 'Golbat', shiny: true, level: 80 }])] },
  ]);
  const wing = rows.find((row) => row.itemId === 'shiny_bat_wing');
  assert.deepEqual([wing.count, wing.bag, wing.stash, wing.evolution.ready, wing.evolution.account], [3, 1, 2, true, 'B']);
  assert.match(context.bagUseHtml(wing), /Golbat → Crobat shiny.*nível 70.*Você tem Golbat shiny nível 80 ✓ · B/);
  assert.deepEqual([context.bagInPlace(wing, 'stash').count, context.bagInPlace(wing, 'bag').count, context.bagInPlace(wing, '').count], [2, 1, 3]);
  assert.deepEqual(Array.from(rows).filter((row) => context.bagHasType(row, 'evo')).map((row) => row.itemId), ['shiny_bat_wing']);
  assert.ok(context.bagSearchText(wing).includes('golbat'));
  const known = new Set([...context.types].map((type) => type[0]));
  for (const id of ['shiny_bat_wing', 'purple_fin', 'fire_stone', 'ultra_ball', 'revive', 'shiny_charm', 'tm_fire', 'boost_stone_x', 'held_x', 'medal_x', 'profession_x', 'straw', 'nada']) assert.ok(known.has(itemType(id)), id);
});
