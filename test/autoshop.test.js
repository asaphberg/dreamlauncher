'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAutoshop, nextPurchase, normalizeProfile, CONFIRM_MS, BLOCK_MS, PARTIAL_MS } = require('../autoshop');
const { codexBridge } = require('../codex-bridge');

const open = [];
test.afterEach(() => { for (const shop of open.splice(0)) shop.dispose(); });

const ITEMS = [
  { id: 'ultra_potion', name: 'Ultra Potion', kind: 'potion', price: 42, heal: 1000 }, { id: 'supreme_potion', name: 'Supreme Potion', kind: 'potion', price: 140, heal: 4000, groupOnly: true },
  { id: 'revive', name: 'Revive', kind: 'revive', price: 300 }, { id: 'ultra_ball', name: 'Ultra Ball', kind: 'ball', price: 130, mult: 4 },
];
// Jogo de mentira: vende na hora, a não ser que 'delivers' esteja desligado.
function world({ money = 1e6, bag = {}, saved = null, delivers = true, busy = false, slots = [1] } = {}) {
  const w = { money, bag: { ultra_potion: 50, supreme_potion: 5, revive: 5, ultra_ball: 5, ...bag }, delivers, busy, trading: false, online: true, characterId: '7', clock: 0, buys: [], disk: structuredClone(saved), pushed: [], running: [] };
  const games = slots.map((slot) => ({ slot, charName: 'Teste', view: { webContents: { isDestroyed: () => false, getURL: () => 'https://jogo.test/', executeJavaScript: async (script) => {
    const command = JSON.parse(/\)\((\{.*\}), \(url\) => import\(url\)\)$/s.exec(script)[1]);
    if (command.type === 'shop') return w.online ? { ok: true, characterId: w.characterId, money: w.money, trading: w.trading, busy: w.busy, items: ITEMS.map((item) => ({ ...item, have: w.bag[item.id] || 0, stash: 0 })) } : { ok: false, reason: 'offline' };
    w.buys.push(command);
    if (w.delivers) { w.money -= command.qty * command.price; w.bag[command.item] = (w.bag[command.item] || 0) + command.qty; }
    return { ok: true };
  } } } }));
  w.create = () => { const shop = createAutoshop({ games, isGameUrl: (url) => url === 'https://jogo.test/', load: () => structuredClone(w.disk), save: (value) => { w.disk = structuredClone(value); }, push: (value) => w.pushed.push(value), pushRunning: (value) => w.running.push(value), now: () => w.clock }); open.push(shop); return shop; };
  w.run = async (shop, ticks) => { for (let i = 0; i < ticks; i++) { w.clock += 4000; await shop.tick(); } };
  w.games = games;
  return w;
}
const rules = (items, extra) => ({ 7: { enabled: true, reserve: 0, items, ...extra } });

test('abrir e marcar não compra nada; só compra depois de ligar', async () => {
  const w = world({ bag: { ultra_potion: 0 } }), shop = w.create();
  await shop.open(1); shop.setItem(1, 'ultra_potion', { on: true, qty: 200 });
  await w.run(shop, 5); assert.deepEqual(w.buys, []);
  assert.equal(shop.setEnabled(1, true).enabled, true);
  await w.run(shop, 3);
  assert.deepEqual(w.buys, [{ type: 'buy', characterId: '7', item: 'ultra_potion', qty: 200, price: 42 }]);
  const state = shop.payload(1);
  assert.deepEqual([state.totals, state.money], [{ purchases: 1, gold: 8400 }, 1e6 - 8400]);
  assert.match(state.log[0].text, /Comprou 200× Ultra Potion por 8\.400 de ouro/);
});

test('sem item marcado não liga', async () => {
  const w = world(), shop = w.create(); await shop.open(1);
  assert.equal(shop.setEnabled(1, true).enabled, false);
});

test('compra só quando chega no limite, e só o que está marcado', async () => {
  const w = world({ bag: { ultra_ball: 11, revive: 0 }, saved: rules({ ultra_ball: { on: true, min: 10, qty: 500 }, revive: { on: false, min: 0, qty: 9 } }) }), shop = w.create();
  await w.run(shop, 6); assert.deepEqual(w.buys, []);
  w.bag.ultra_ball = 10; await w.run(shop, 4);
  assert.deepEqual(w.buys.map((buy) => [buy.item, buy.qty]), [['ultra_ball', 500]]);
});

test('uma compra por vez: não repete enquanto a anterior não chega', async () => {
  const w = world({ delivers: false, saved: rules({ ultra_ball: { on: true, min: 10, qty: 500 }, revive: { on: true, min: 10, qty: 9 } }) }), shop = w.create();
  await w.run(shop, 3 + Math.floor(CONFIRM_MS / 4000));
  assert.equal(w.buys.length, 1);
});

test('compra que não chega: espera 10 minutos, e desliga na terceira seguida', async () => {
  const w = world({ delivers: false, saved: rules({ revive: { on: true, min: 10, qty: 9 } }) }), shop = w.create();
  await w.run(shop, 20); assert.equal(w.buys.length, 1); assert.match(shop.payload(1).detail, /10 minutos/);
  await w.run(shop, Math.ceil(BLOCK_MS / 4000) * 3);
  assert.equal(w.buys.length, 3); assert.equal(w.disk['7'].enabled, false);
  assert.match(w.running.at(-1).stopped, /três compras/);
});

test('em chefe ou torre a falha não desliga o Autoshop', async () => {
  const w = world({ delivers: false, busy: true, saved: rules({ revive: { on: true, min: 10, qty: 9 } }) }), shop = w.create();
  await w.run(shop, Math.ceil(BLOCK_MS / 4000) * 5);
  assert.ok(w.buys.length >= 4); assert.equal(w.disk['7'].enabled, true);
});

test('nunca passa do ouro que o jogador quer guardar', async () => {
  const w = world({ money: 100000, bag: { ultra_ball: 0 }, saved: rules({ ultra_ball: { on: true, min: 0, qty: 1000 } }, { reserve: 74000 }) }), shop = w.create();
  await w.run(shop, 5);
  assert.deepEqual(w.buys.map((buy) => buy.qty), [200], 'compra o que cabe: 26.000 / 130');
  w.bag.ultra_ball = 0; w.money = 74129; await w.run(shop, Math.ceil(PARTIAL_MS / 4000) + 5);
  assert.equal(w.buys.length, 1); assert.ok(w.money >= 74000); assert.match(shop.payload(1).detail, /Sem ouro/);
});

test('com pouco ouro compra em partes, no máximo uma por minuto', async () => {
  const w = world({ money: 1300, bag: { ultra_ball: 0 }, saved: rules({ ultra_ball: { on: true, min: 20, qty: 1000 } }) }), shop = w.create();
  await w.run(shop, 4); assert.equal(w.buys.length, 1);
  w.money = 1300; await w.run(shop, 5); assert.equal(w.buys.length, 1);
  await w.run(shop, Math.ceil(PARTIAL_MS / 4000)); assert.equal(w.buys.length, 2);
});

test('personagem entrando: espera a mochila carregar antes de comprar', async () => {
  const w = world({ bag: { revive: 0 }, saved: rules({ revive: { on: true, min: 0, qty: 9 } }) }), shop = w.create();
  await w.run(shop, 1); w.bag.revive = 900; await w.run(shop, 4);
  assert.deepEqual(w.buys, []);
  w.online = false; await w.run(shop, 2); w.online = true; w.bag.revive = 0; await w.run(shop, 1); assert.deepEqual(w.buys, []);
});

test('cada personagem tem a sua lista, e volta ligado depois de reabrir sem abrir a aba', async () => {
  const w = world({ bag: { revive: 0 }, saved: { ...rules({ revive: { on: true, min: 0, qty: 9 } }), 8: { enabled: false, items: { revive: { on: true, qty: 5 } } } } }), shop = w.create();
  w.characterId = '8'; await w.run(shop, 6); assert.deepEqual(w.buys, []);
  w.characterId = '7'; await w.run(shop, 4); assert.deepEqual(w.buys.map((buy) => [buy.characterId, buy.qty]), [['7', 9]]);
});

test('em troca com outro jogador não compra', async () => {
  const w = world({ bag: { revive: 0 }, saved: rules({ revive: { on: true, min: 0, qty: 9 } }) }), shop = w.create();
  w.trading = true; await w.run(shop, 6); assert.deepEqual(w.buys, []);
  w.trading = false; await w.run(shop, 2); assert.equal(w.buys.length, 1);
});

test('números inválidos viram valores seguros', async () => {
  const profile = normalizeProfile({ enabled: 1, reserve: -5, items: { revive: { on: 'sim', min: -3, qty: 9e9 }, 'x"><': { on: true } } });
  assert.deepEqual(profile, { enabled: false, reserve: 0, items: { revive: { on: false, min: 0, qty: 50000 } } });
  const w = world(), shop = w.create(); await shop.open(1);
  shop.setItem(1, 'revive', { on: true, qty: 30 }); shop.setItem(1, 'revive', { qty: '' }); shop.setItem(1, 'master_ball', { on: true });
  const row = shop.payload(1).items.find((item) => item.id === 'revive');
  assert.deepEqual([row.on, row.qty, Object.keys(w.disk['7'].items)], [true, 100, ['revive']]);
});

test('regra pura: respeita bloqueio e segue para o próximo item', () => {
  const state = { money: 1e6, items: ITEMS.map((item) => ({ ...item, have: 0 })) };
  const profile = normalizeProfile({ items: { ultra_potion: { on: true, qty: 10 }, revive: { on: true, qty: 2 } } });
  assert.equal(nextPurchase(state, profile).item, 'ultra_potion');
  assert.equal(nextPurchase(state, profile, { ultra_potion: 'x' }).item, 'revive');
  assert.equal(nextPurchase(state, normalizeProfile(null)).type, 'idle');
});

test('a ponte só lista e só compra o que a Loja vende por ouro, pelo preço combinado', async () => {
  const calls = [], hud = { money: 5000, bag: { revive: 3 }, stash: { revive: 7 } };
  const store = Object.assign(() => {}, { getState: () => ({ screen: 'game', registerCodex() {}, setHunt() {}, tradeItem: (...args) => { calls.push(args); return { ok: false, reason: 'Loja indisponível.' }; }, hud, progress: {}, trade: null }) });
  const items = { fire_stone: { id: 'fire_stone', kind: 'stone', sell: 250 }, revive: { id: 'revive', name: 'Revive', kind: 'revive', buy: 300 }, premier_ball: { id: 'premier_ball', name: 'Dream Ball', kind: 'ball' }, vip: { id: 'vip', kind: 'boost', buy: 1 } };
  const page = { __dreamlauncherCodex: { store, items, texts: {}, character: { getState: () => ({ selectedCharacterId: 7 }) } }, document: {}, location: {} };
  const ask = (command) => codexBridge(command, null, page);
  const shop = await ask({ type: 'shop' });
  assert.deepEqual(shop.items.map((item) => [item.id, item.price, item.have, item.stash]), [['revive', 300, 3, 7]]); assert.equal(shop.money, 5000);
  assert.equal(shop.items[0].weak, false);
  const buy = (extra) => ask({ type: 'buy', characterId: '7', item: 'revive', qty: 2, price: 300, ...extra });
  for (const extra of [{ characterId: '8' }, { price: 299 }, { qty: 0 }, { qty: 1.5 }, { qty: 50001 }, { qty: 17 }, { item: 'vip', price: 1 }, { item: 'premier_ball' }]) assert.equal((await buy(extra)).ok, false, JSON.stringify(extra));
  assert.deepEqual(calls, []);
  assert.equal((await buy()).ok, true); assert.deepEqual(calls, [['buy', 'revive', 2]]);
  hud.bag = undefined; assert.equal((await ask({ type: 'shop' })).ok, false, 'sem mochila legível não há compra');
});
