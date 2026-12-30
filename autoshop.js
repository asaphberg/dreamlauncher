'use strict';

// Autoshop: repõe poção, revive e bola na Loja do jogo (só com ouro) quando o estoque da mochila chega no limite escolhido.
const { runInPage } = require('./codex-bridge');

const TICK_MS = 4000;
const CONFIRM_MS = 20000;       // sem o item aparecer na mochila nesse prazo, a compra é dada como perdida
const BLOCK_MS = 10 * 60000;    // quanto espera antes de tentar de novo o item que falhou
const PARTIAL_MS = 60000;       // com pouco ouro compra o que der, no máximo uma vez por minuto
const MAX_UNCONFIRMED = 3;
const MAX_QTY = 50000;          // teto do jogo por compra
const SETTLE_TICKS = 2;         // leituras de espera quando o personagem entra, até a mochila carregar
const DEFAULT_QTY = { potion: 1000, revive: 100, ball: 1000 };
const OFFLINE = 'Entre com o seu personagem no jogo.';

const number = (value) => Number(value || 0).toLocaleString('pt-BR');
function whole(value, min, max, fallback) {
  const parsed = value === '' || value == null ? NaN : Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}
function normalizeRule(value, kind) {
  const input = value && typeof value === 'object' ? value : {};
  return { on: input.on === true, min: whole(input.min, 0, 1e6, 0), qty: whole(input.qty, 1, MAX_QTY, DEFAULT_QTY[kind] || 100) };
}
function normalizeProfile(value) {
  const input = value && typeof value === 'object' ? value : {}, items = {};
  for (const [id, rule] of Object.entries(input.items && typeof input.items === 'object' ? input.items : {})) if (/^[a-z0-9_]{1,40}$/.test(id)) items[id] = normalizeRule(rule);
  return { enabled: input.enabled === true, reserve: whole(input.reserve, 0, Number.MAX_SAFE_INTEGER, 0), items };
}

// blocks: { item: motivo } do que falhou há pouco; 'partial:item' = já comprou só uma parte neste minuto.
function nextPurchase(state, profile, blocks = {}) {
  const watched = state.items.filter((item) => profile.items[item.id] && profile.items[item.id].on);
  if (!watched.length) return { type: 'idle', reason: 'Nenhum item marcado.' };
  const notes = [];
  for (const item of watched) {
    const rule = profile.items[item.id];
    if (item.have > rule.min) continue;
    if (blocks[item.id]) { notes.push(`${item.name}: ${blocks[item.id]}`); continue; }
    const qty = Math.min(rule.qty, MAX_QTY, Math.floor((state.money - profile.reserve) / item.price));
    if (!(qty >= 1)) { notes.push(`Sem ouro para comprar ${item.name}${profile.reserve ? ' sem passar do limite' : ''}.`); continue; }
    if (qty < rule.qty && blocks['partial:' + item.id]) { notes.push(`Pouco ouro para comprar ${item.name}.`); continue; }
    return { type: 'buy', item: item.id, name: item.name, qty, price: item.price, cost: qty * item.price, partial: qty < rule.qty };
  }
  return notes.length ? { type: 'wait', reason: notes[0] } : { type: 'watch', reason: `${watched.length} ${watched.length > 1 ? 'itens' : 'item'}` };
}

function itemNote(item) {
  const parts = item.kind === 'potion' ? [`cura ${number(item.heal)}`] : item.kind === 'ball' ? [`captura ×${number(item.mult || 1)}`] : ['levanta o desmaiado'];
  if (item.weak) parts.push('não captura os mais fortes');
  if (item.groupOnly) parts.push('só na hunt em grupo');
  if (item.stash) parts.push(`mais ${number(item.stash)} no stash`);
  return parts.join(' · ');
}

function createAutoshop({ games, isGameUrl, load, save, push, pushRunning = () => {}, now = Date.now }) {
  const saved = load() || {};
  let openSlot = null, timer = null, announced = '';

  const own = (characterId) => normalizeProfile(Object.prototype.hasOwnProperty.call(saved, characterId) ? saved[characterId] : null);
  function store(shop) {
    if (!shop.characterId) return;
    Object.defineProperty(saved, shop.characterId, { value: shop.profile, enumerable: true, configurable: true, writable: true });
    save(saved);
  }
  function shopOf(slot) {
    const game = games.find((item) => item.slot === slot);
    if (!game) return null;
    if (!game._autoshop) game._autoshop = { characterId: null, profile: normalizeProfile(null), state: null, pending: null, blocks: {}, unconfirmed: 0, settle: SETTLE_TICKS, busy: false, status: 'Desligado', detail: '', totals: { purchases: 0, gold: 0 }, log: [] };
    return game._autoshop;
  }
  function say(shop, text, kind) { shop.log.unshift({ at: now(), text, kind }); shop.log.length = Math.min(shop.log.length, 60); }
  function status(shop, text, detail = '') { shop.status = text; shop.detail = detail; }
  function activeBlocks(shop) {
    const active = {};
    for (const [key, value] of Object.entries(shop.blocks)) if (value.until > now()) active[key] = value.reason; else delete shop.blocks[key];
    return active;
  }

  function fail(shop, reason, elsewhere) {
    const buy = shop.pending; shop.pending = null;
    shop.blocks[buy.item] = { reason: 'a compra não foi confirmada; tento de novo em 10 minutos', until: now() + BLOCK_MS };
    say(shop, `Compra de ${number(buy.qty)}× ${buy.name} não confirmada (${reason}).`, 'warn');
    // Dentro de chefe, torre ou raid a loja pode estar fechada: isso não é defeito.
    if (elsewhere || ++shop.unconfirmed < MAX_UNCONFIRMED) return;
    shop.profile.enabled = false; store(shop);
    say(shop, 'Autoshop desligado: três compras seguidas sem confirmação. Confira a Loja do jogo antes de ligar de novo.', 'warn');
  }
  async function step(game, shop) {
    const state = await runInPage(game, { type: 'shop' }, isGameUrl);
    if (!state || !state.ok) {
      // Sem ver a mochila não dá para saber se a compra chegou: quem decide é o estoque, na volta.
      shop.state = null; shop.pending = null; shop.settle = SETTLE_TICKS; status(shop, shop.profile.enabled ? 'Esperando' : 'Desligado', OFFLINE);
      return;
    }
    if (shop.characterId !== state.characterId) {
      Object.assign(shop, { characterId: state.characterId, profile: own(state.characterId), pending: null, blocks: {}, unconfirmed: 0, settle: SETTLE_TICKS, totals: { purchases: 0, gold: 0 }, log: [] });
    }
    shop.state = state;
    if (shop.pending) {
      const buy = shop.pending, item = state.items.find((value) => value.id === buy.item), have = item ? item.have : 0;
      if (have - buy.have >= Math.ceil(buy.qty / 2)) {
        shop.pending = null; shop.unconfirmed = 0; shop.totals.purchases++; shop.totals.gold += buy.cost;
        say(shop, `Comprou ${number(buy.qty)}× ${buy.name} por ${number(buy.cost)} de ouro.`, 'ok');
      } else {
        buy.have = have;   // a caçada continua gastando enquanto a compra não chega
        if (now() - buy.at <= CONFIRM_MS) return;
        fail(shop, 'o item não chegou na mochila', !!state.busy);
      }
    }
    const settling = shop.settle > 0;
    if (settling) shop.settle--;
    if (!shop.profile.enabled) { status(shop, 'Desligado'); return; }
    if (settling) { status(shop, 'Conferindo', 'Lendo a mochila.'); return; }
    if (state.trading) { status(shop, 'Esperando', 'Você está em troca com outro jogador.'); return; }
    const next = nextPurchase(state, shop.profile, activeBlocks(shop));
    if (next.type !== 'buy') { status(shop, next.type === 'watch' ? 'Vigiando' : 'Esperando', next.reason); return; }
    shop.pending = { ...next, at: now(), have: state.items.find((item) => item.id === next.item).have };
    if (next.partial) shop.blocks['partial:' + next.item] = { reason: 'pouco ouro', until: now() + PARTIAL_MS };
    status(shop, 'Comprando', `${number(next.qty)}× ${next.name}`);
    const answer = await runInPage(game, { type: 'buy', characterId: shop.characterId, item: next.item, qty: next.qty, price: next.price }, isGameUrl);
    if (!answer || !answer.ok) fail(shop, answer && answer.reason || 'sem conexão com o jogo', !!state.busy);
  }
  async function tickGame(game) {
    const shop = shopOf(game.slot);
    if (shop.busy) return;
    shop.busy = true;
    try { await step(game, shop); }
    catch { shop.state = null; shop.pending = null; shop.settle = SETTLE_TICKS; status(shop, shop.profile.enabled ? 'Esperando' : 'Desligado', 'O jogo está carregando.'); }
    finally { shop.busy = false; }
    publish(game.slot);
  }

  function payload(slot) {
    const accounts = games.map((game) => ({ slot: game.slot, name: game.charName || `Tela ${game.slot}`, running: !!(game._autoshop && game._autoshop.profile.enabled) }));
    const shop = slot == null ? null : shopOf(slot);
    if (!shop) return { slot: null, accounts, ready: false, items: [] };
    const { profile, state } = shop;
    return { slot, accounts, ready: !!state, characterId: shop.characterId, enabled: profile.enabled, status: shop.status, detail: shop.detail, reserve: profile.reserve, totals: shop.totals, log: shop.log.slice(0, 30), money: state ? state.money : 0,
      items: state ? state.items.map((item) => ({ id: item.id, name: item.name, kind: item.kind, price: item.price, have: item.have, note: itemNote(item), ...normalizeRule(profile.items[item.id], item.kind) })) : [] };
  }
  // Avisa o botão da barra quando liga ou desliga, mesmo com o painel fechado.
  function announce(slot) {
    const slots = games.filter((game) => game._autoshop && game._autoshop.profile.enabled).map((game) => game.slot), key = slots.join(',');
    if (key === announced) return;
    const shop = slot != null && announced.split(',').includes(String(slot)) && !slots.includes(slot) ? shopOf(slot) : null;
    announced = key;
    pushRunning({ slots, stopped: shop && shop.unconfirmed >= MAX_UNCONFIRMED ? 'desligado, três compras seguidas sem confirmação.' : '' });
  }
  function publish(slot) { announce(slot); if (openSlot === slot) push(payload(slot)); }

  // Com o Autoshop ligado em algum personagem, toda tela é conferida: ele pode entrar em qualquer uma.
  const active = (game) => game.slot === openSlot || Object.values(saved).some((value) => value && value.enabled === true);
  async function tick() { await Promise.all(games.filter(active).map(tickGame)); }
  function wake() {
    const needed = games.some(active) || Object.values(saved).some((value) => value && value.enabled === true);
    if (needed && !timer) timer = setInterval(() => { wake(); tick().catch(() => {}); }, TICK_MS);
    if (!needed && timer) { clearInterval(timer); timer = null; }
    announce(null);
  }
  function change(slot, apply) {
    const shop = shopOf(slot);
    if (shop && shop.characterId) { apply(shop); store(shop); wake(); announce(slot); }
    return payload(slot);
  }

  wake();
  return {
    async open(slot) {
      openSlot = games.some((game) => game.slot === slot) ? slot : games.length ? games[0].slot : null;
      wake();
      if (openSlot != null) await tickGame(games.find((game) => game.slot === openSlot));
      return payload(openSlot);
    },
    close() { openSlot = null; wake(); },
    setItem(slot, id, value) {
      return change(slot, (shop) => {
        const item = shop.state && shop.state.items.find((entry) => entry.id === id);
        if (!item || !value || typeof value !== 'object') return;
        shop.profile.items[id] = normalizeRule({ ...normalizeRule(shop.profile.items[id], item.kind), ...value }, item.kind);
        delete shop.blocks[id];
      });
    },
    setReserve(slot, value) { return change(slot, (shop) => { shop.profile.reserve = whole(value, 0, Number.MAX_SAFE_INTEGER, shop.profile.reserve); }); },
    setEnabled(slot, on) {
      return change(slot, (shop) => {
        const marked = Object.values(shop.profile.items).some((rule) => rule.on);
        const next = on === true && marked;
        if (next === shop.profile.enabled) return;
        shop.profile.enabled = next; shop.blocks = {}; shop.unconfirmed = 0;
        say(shop, next ? 'Autoshop ligado.' : 'Você desligou o Autoshop.', 'info');
        status(shop, next ? 'Vigiando' : 'Desligado');
      });
    },
    payload, tick,
    dispose() { if (timer) clearInterval(timer); timer = null; },
  };
}

module.exports = { createAutoshop, nextPurchase, normalizeProfile, normalizeRule, CONFIRM_MS, BLOCK_MS, PARTIAL_MS, MAX_QTY };
