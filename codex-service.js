'use strict';

// Liga um piloto do Codex a cada tela do jogo, guarda as linhas marcadas e monta o que o painel mostra.
const { runInPage } = require('./codex-bridge');
const { createPilot } = require('./codex-pilot');
const { huntNeed, itemOf, lineView, lineViews, otherLineViews, normalizeOptions, parseMedal, prepare, quantityOf, refinePlan, refusedShinies, targetOf, weakestHunts, wantsShiny, NOT_HUNTED, entryBonus, lineBonus, lineCategory, lineKinds, lineGrades, medalName, GRADE_NAMES: GRADES } = require('./codex-logic');

const ITEM_SOURCES = require('./assets/codex-sources.json');

const TICK_MS = 4000;
const SAVE_VERSION = 2;
const TYPES = { normal: 'normal', fire: 'fogo', water: 'água', grass: 'planta', electric: 'elétrico', ice: 'gelo', fighting: 'lutador', poison: 'venenoso', ground: 'terra', flying: 'voador', psychic: 'psíquico', bug: 'inseto', rock: 'pedra', ghost: 'fantasma', dragon: 'dragão', dark: 'sombrio', steel: 'aço', fairy: 'fada' };
const ELEMENT_LINE = /^medal_elem_([a-z]+?)((?:_(?:bronze|silver|gold|diamond))+)(_shiny)?(?:_(\d+))?$/;

const title = (id) => String(id || '').split('_').filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
const joinWords = (words, last) => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}`;

function lineName(id, world) {
  if (world.names && world.names[id]) return world.names[id];
  if (id.startsWith('expedition_')) { const key = id.slice('expedition_'.length); return `Expedição do ${world.index.names[key] || title(key)}`; }
  const element = ELEMENT_LINE.exec(id);
  if (element) return `Medalhas de ${TYPES[element[1]] || element[1]}: ${joinWords(element[2].split('_').filter(Boolean).map((grade) => GRADES[grade]), 'e')}${element[3] ? ' shiny' : ''}${Number(element[4]) > 1 ? ` (${element[4]})` : ''}`;
  return title(id);
}
function bonusName(kind, world) {
  const resist = /^resist([A-Z][a-z]+)$/.exec(kind);
  return resist ? `Resist. a ${TYPES[resist[1].toLowerCase()] || resist[1]}` : world.bonusNames && world.bonusNames[kind] || String(kind || '');
}
// Igual à tela do jogo: o valor já é porcento, e os bem pequenos ganham mais casas.
const bonusValue = (value) => value.toLocaleString('pt-BR', { maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2 });
function lineBonusText(collection, world) {
  const { kind, total, extra, cap } = lineBonus(world.catalog, collection), name = bonusName(kind, world);
  if (cap !== null) return `+${bonusValue(cap)}${kind === 'critPenetration' ? '%' : ''} ${name} com a linha completa`;
  return `+${bonusValue(total)}% ${name} com a linha completa (+${bonusValue(extra)}% só no final)`;
}
function entryBonusText(entry, collection, world) {
  const { kind, cap } = lineBonus(world.catalog, collection);
  if (cap !== null && entry.bonus && entry.bonus.kind === kind) return kind === 'critPenetration' ? 'só conta com a linha completa' : `soma para até +${bonusValue(cap)} ${bonusName(kind, world)}`;
  return entry.bonus ? `+${bonusValue(entryBonus(world.catalog, entry))}% ${bonusName(entry.bonus.kind, world)}` : '';
}
function entryTitle(entry, world) {
  const target = targetOf(entry), level = target ? ` +${target}` : '';
  if (entry.kind === 'mon') {
    const req = entry.mon, essences = [...new Set([req.essence, ...(req.acceptedEssences || [])])];
    const parts = [req.species ? `${req.species} ${joinWords(essences, 'ou')}` : `Qualquer ${joinWords(essences, 'ou')}`];
    if (req.type && !req.species) parts.push(`do tipo ${TYPES[req.type] || req.type}`);
    if (req.shiny || req.shinyMinTier) parts.push('shiny');
    if (req.shinyMinTier) parts.push(req.shinyMaxTier && req.shinyMaxTier !== req.shinyMinTier ? `${req.shinyMinTier} a ${req.shinyMaxTier}` : req.shinyMinTier);
    if (req.minTier !== undefined) parts.push(`tier ${req.minTier} ou melhor`);
    return parts.join(' ') + level;
  }
  if (entry.kind === 'anyMedal') return `Qualquer medalha de ${GRADES[entry.anyMedal.grade]}${entry.anyMedal.shiny ? ' shiny' : ''} (tier ${entry.anyMedal.minTier} ou melhor)${level}`;
  const medal = medalName(itemOf(entry), world.index.names);
  if (medal) return medal + level;
  return `${quantityOf(entry).toLocaleString('pt-BR')}× ${world.itemNames && world.itemNames[itemOf(entry)] || title(itemOf(entry))}${level}`;
}
const TIER_LABEL = { UR: 'A', Legend: 'S', Mitico: 'S+' };   // como o jogo mostra
function monText(mon, world) {
  const tier = mon.shiny && world && world.shinyTiers && world.shinyTiers[mon.species];
  return `${mon.shiny ? 'Shiny ' : ''}${mon.species}${tier ? ` ${TIER_LABEL[tier] || tier}` : ''} Nv. ${mon.level}${mon.refine ? ` +${mon.refine}` : ''}`;
}
function tierLabel(ctx, key) { const tier = ctx.shinyTiers && (ctx.shinyTiers[ctx.index.names[key]] || ctx.shinyTiers[key]); return TIER_LABEL[tier] || tier || ''; }
// Os shinies que a pessoa tem e que o piloto não vai usar aqui, com o motivo de cada um.
function refusedText(entry, view, ctx) {
  if (view.status === 'done' || view.status === 'manual') return '';
  const groups = new Map();
  for (const { mon, reason } of refusedShinies(ctx, entry)) { if (reason === 'é de outro tipo') continue; const text = `${mon.species} ${tierLabel(ctx, mon.key)} (${reason})`; groups.set(text, (groups.get(text) || 0) + 1); }
  const list = [...groups].map(([text, n]) => n > 1 ? `${n}× ${text}` : text);
  return list.length ? `Seus shinies que não servem: ${list.slice(0, 8).join(', ')}${list.length > 8 ? ` e mais ${list.length - 8}` : ''}` : '';
}
function sourceText(entry, view, ctx) {
  if (NOT_HUNTED.has(itemOf(entry))) return 'material do Hazard, que o piloto não caça';
  const need = huntNeed({ ...ctx, autoSell: {}, pauseWildCatch: false, pauseShinyCatch: false }, entry, { status: 'missing' });
  if (!need || need.blocked) return need && need.blocked || '';
  if (!need.hunts.length) return 'não sei de onde vem';
  const hunts = weakestHunts(ctx, entry, need.hunts), where = hunts.length > 12 ? 'várias hunts' : hunts.slice(0, 3).map((hunt) => hunt.name).join(', ');
  const tier = entry.kind === 'mon' && wantsShiny(entry.mon) ? tierLabel(ctx, hunts[0].species) : '';
  return `caça ${tier ? `shiny ${tier} ` : ''}em ${where}${need.shinyOnly ? ', só cai quando aparece um shiny' : ''}${entry.kind === 'mon' && wantsShiny(entry.mon) ? '; sem Conta VIP, a bola no shiny é você quem joga' : ''}`;
}
// Combinar não é um estado da linha: a medalha ainda falta, mas já existe com que fazê-la.
const shownStatus = (view) => view.combine ? 'combine' : view.status;
function combineText(plan) {
  const from = parseMedal(plan.item), to = parseMedal(plan.to), makes = parseMedal(plan.makes);
  const steps = plan.to === plan.makes ? '' : `, até chegar em 1 de ${GRADES[makes.grade]}`;
  return `Dá para combinar: ${plan.groups * plan.size} de ${GRADES[from.grade]} viram ${plan.groups} de ${GRADES[to.grade]}${steps}`;
}
function entryText(entry, view, world, ctx) {
  if (view.wait) return `${entryText(entry, { ...view, wait: '' }, world, ctx)} · ${view.wait}`;
  if (view.combine) {
    const chance = view.target ? refinePlan(world.catalog.refine, 0, view.target).chance * 100 : 0;
    return combineText(view.combine) + (view.target ? `. Depois refina até +${view.target}: ${chance.toLocaleString('pt-BR', { maximumFractionDigits: chance < 1 ? 2 : 0 })}% de chance` : '');
  }
  const source = ctx && view.status === 'missing' ? sourceText(entry, view, ctx) : '', from = source ? ` · ${source}` : '';
  const number = (value) => Number(value || 0).toLocaleString('pt-BR');
  switch (view.status) {
    case 'done': return 'Registrado';
    case 'ready': return view.mon ? `Pronto: entrega ${monText(view.mon, world)}` : 'Pronto para registrar';
    case 'refine': {
      const plan = refinePlan(world.catalog.refine, view.from, view.target);
      const chance = plan.chance * 100;
      return `Refinar ${view.mon ? monText(view.mon, world) : `de +${view.from}`} até +${view.target}: ${chance.toLocaleString('pt-BR', { maximumFractionDigits: chance < 1 ? 2 : 0 })}% de chance, até ${number(plan.dust)} de pó`;
    }
    case 'stash': return `Tem ${number(view.stash)} no stash: retira e segue`;
    case 'depot': {
      const from = view.mon.refine || 0, where = `Está no Depósito: ${monText(view.mon, world)}`;
      if (from >= view.target) return where;
      const chance = refinePlan(world.catalog.refine, from, view.target).chance * 100;
      return `${where}. Tira de lá e refina até +${view.target}: ${chance.toLocaleString('pt-BR', { maximumFractionDigits: chance < 1 ? 2 : 0 })}% de chance`;
    }
    case 'held': return `Você tem${view.mon ? ` (${monText(view.mon, world)})` : ''}, mas está guardado para uma linha marcada`;
    case 'waiting': case 'locked': case 'manual': return view.note || '';
    default: return (view.unsure ? 'Falta (daria para combinar, mas o jogo não garante 100% agora)' : view.toward ? `Falta: tem ${number(view.toward.have)} de ${number(view.toward.need)} de ${GRADES[parseMedal(view.toward.item).grade]} para combinar` : view.protectedNote ? `Falta (${view.protectedNote})` : view.need > 1 ? `Falta: tem ${number(view.have)} de ${number(view.need)}` : 'Falta conseguir') + from;
  }
}

// ---- o que o piloto está fazendo e a fila, em uma frase por linha: [na fila, agora] ----
const ACT_TEXT = {
  register: ['Entregar', 'Entregando'], withdraw: ['Tirar do stash', 'Tirando do stash'], fromDepot: ['Tirar do Depósito', 'Tirando do Depósito'],
  refine: ['Refinar', 'Refinando'], breakStones: ['Quebrar stones para refinar', 'Quebrando stones para refinar'], combine: ['Combinar para ter', 'Combinando para ter'],
};
function progressText(view) {
  const number = (value) => Number(value || 0).toLocaleString('pt-BR');
  if (view.toward) return ` (tem ${number(view.toward.have)} de ${number(view.toward.need)} de ${GRADES[parseMedal(view.toward.item).grade]} para combinar)`;
  return view.need > 1 ? ` (tem ${number(view.have)} de ${number(view.need)})` : '';
}
function queueText(row, world) {
  if (!row.left) return 'Completa';
  const tense = row.now ? 1 : 0, hunting = row.hunt && row.now && row.hunt.round === 0 && !row.acting;
  if (row.act && !hunting) return `${ACT_TEXT[row.act.type][tense]}: ${entryTitle(row.act.item.entry, world)}`;
  if (!row.hunt) return row.why || 'Nada que dê para fazer agora.';
  const { hunt, items, stones } = row.hunt, where = `${['Caçar', 'Caçando'][tense]} em ${hunt.name}`;
  if (stones) return `${where}: stones para virar Pó de Pedra`;
  return `${where}: ${entryTitle(items[0].entry, world)}${progressText(items[0].view)}${items.length > 1 ? ` e mais ${items.length - 1}` : ''}`;
}
const QUEUE_STATE = ['next', 'next', 'stuck', 'done'];

const BONUS_ORDER = ['gold', 'loot', 'xp', 'catch', 'shiny', 'damage', 'hp', 'critChance', 'critDamage', 'lifeLeech', 'evasion', 'accuracy', 'critResist', 'critDamageResist', 'critPenetration', 'moveSpeed', 'damageReduction', 'elementResist'];
// O que não muda enquanto o jogo está aberto: categoria, bônus, grau e os nomes que a busca encontra.
const FACTS = new WeakMap();
function lineFacts(collection, world) {
  let facts = FACTS.get(collection);
  if (facts) return facts;
  const words = new Set();
  for (const entry of collection.entries) {
    const item = itemOf(entry), medal = parseMedal(item);
    if (entry.kind === 'mon') { words.add(entry.mon.species || ''); words.add(TYPES[entry.mon.type] || ''); }
    else if (medal) words.add(world.index.names[medal.species] || title(medal.species));
    else if (item) { words.add(world.itemNames && world.itemNames[item] || title(item)); words.add(title(item)); }
  }
  facts = { category: lineCategory(collection), kinds: lineKinds(collection), grades: lineGrades(collection), search: [...words].filter(Boolean).join(' ') };
  FACTS.set(collection, facts);
  return facts;
}

function createCodexService({ games, isGameUrl, load, save, observed, push, pushRunning = () => {}, lock = null }) {
  const saved = load() || {};
  let openSlot = null, detailId = null, timer = null, announced = '';

  function profile(characterId) {
    const value = characterId && Object.prototype.hasOwnProperty.call(saved, characterId) ? saved[characterId] : null;
    return { lines: value && Array.isArray(value.lines) ? value.lines.filter((id) => typeof id === 'string') : [], options: normalizeOptions({ ...(value && value.options), ...(value && value.version === SAVE_VERSION ? {} : { allowShiny: true }) }), kept: value && value.kept && typeof value.kept === 'object' ? value.kept : {} };
  }
  function store(pilot) {
    if (!pilot.characterId) return;
    Object.defineProperty(saved, pilot.characterId, { value: { version: SAVE_VERSION, lines: pilot.lines, options: pilot.options, kept: pilot.kept }, enumerable: true, configurable: true, writable: true });
    save(saved);
  }
  function pilotOf(slot) {
    const game = games.find((item) => item.slot === slot);
    if (!game) return null;
    if (!game._codex) {
      const pilot = createPilot({ bridge: (command) => runInPage(game, command, isGameUrl), observed, sources: ITEM_SOURCES, onChange: () => publish(slot), onKept: () => { store(game._codex); wake(); }, onLines: () => store(game._codex), lineLabel: (id) => lineName(id, pilot.world),
        mayAct: () => lock ? lock.waiting('codex', slot, pilot.characterId) : '',
        onCharacter: (characterId) => { const own = profile(characterId); pilot.lines = own.lines; pilot.options = own.options; pilot.kept = own.kept; } });
      pilot.options = normalizeOptions(null);
      game._codex = pilot;
    }
    return game._codex;
  }

  function payload(slot) {
    const accounts = games.map((game) => ({ slot: game.slot, name: game.charName || `Tela ${game.slot}`, running: !!(game._codex && game._codex.running) }));
    const pilot = slot == null ? null : pilotOf(slot);
    if (!pilot) return { slot: null, accounts, ready: false, lines: [] };
    const base = { slot, accounts, ready: !!(pilot.world && pilot.state), running: pilot.running, status: pilot.status, detail: pilot.detail, options: pilot.options, totals: pilot.totals, log: pilot.log, queue: [], changed: Object.keys(pilot.kept).length > 0, selected: pilot.lines, lines: [] };
    if (!base.ready) return base;
    const ctx = prepare(pilot.world, pilot.state, pilot.options), marked = new Set(pilot.lines);
    base.dust = Number(pilot.state.bag.stone_dust || 0) + Number(pilot.state.stash.stone_dust || 0);
    base.queue = pilot.queue().map((row) => ({ id: row.id, name: lineName(row.id, pilot.world), done: row.done, total: row.total, state: row.now ? 'now' : QUEUE_STATE[row.rank[0]], text: queueText(row, pilot.world) }));
    const favorites = new Set(pilot.state.favorites || []);
    const kinds = new Set(pilot.world.catalog.collections.flatMap((collection) => lineFacts(collection, pilot.world).kinds));
    base.bonusKinds = [...BONUS_ORDER.filter((kind) => kinds.has(kind)), ...[...kinds].filter((kind) => !BONUS_ORDER.includes(kind))].map((id) => ({ id, name: bonusName(id, pilot.world) }));
    const views = new Map(lineViews(ctx, pilot.world.catalog.collections.filter((collection) => marked.has(collection.id))).concat(pilot.options.deliverOthers ? otherLineViews(ctx, pilot.lines) : []).map((view) => [view.id, view]));
    base.lines = pilot.world.catalog.collections.map((collection) => {
      const view = views.get(collection.id) || lineView(ctx, collection);
      const line = { id: view.id, name: lineName(view.id, pilot.world), bonus: lineBonusText(collection, pilot.world), done: view.done, total: view.total, selected: marked.has(view.id), ...lineFacts(collection, pilot.world),
        favorite: favorites.has(view.id), complete: view.complete, started: view.started, ready: view.ready, refine: Math.max(0, ...collection.entries.map(targetOf)), states: view.entries.map((item) => shownStatus(item.view)) };
      if (view.id === detailId) line.entries = view.entries.map(({ entry, view: state }) => ({ title: entryTitle(entry, pilot.world), bonus: entryBonusText(entry, collection, pilot.world), status: shownStatus(state), text: entryText(entry, state, pilot.world, ctx), why: refusedText(entry, state, ctx) }));
      return line;
    });
    return base;
  }
  // Avisa o botão da barra quando algum piloto liga ou desliga, mesmo com o painel fechado.
  function announce(slot) {
    const slots = games.filter((game) => game._codex && game._codex.running).map((game) => game.slot), key = slots.join(',');
    if (key === announced) return;
    const pilot = announced.split(',').includes(String(slot)) && !slots.includes(slot) ? pilotOf(slot) : null;
    announced = key;
    pushRunning({ slots, stopped: pilot ? pilot.detail : '' });
  }
  function publish(slot) { announce(slot); if (openSlot === slot) push(payload(slot)); }

  // Ajustes do jogo ainda por devolver: vale também para o que ficou de quando o launcher foi fechado com o piloto ligado.
  // Confere todas as telas, porque o personagem pode entrar em qualquer uma.
  const owes = () => Object.values(saved).some((value) => value && value.kept && Object.keys(value.kept).length > 0);
  const active = (game) => game.slot === openSlot || (game._codex && !game._codex.idle()) || owes();
  async function tick() {
    await Promise.all(games.filter(active).map(async (game) => {
      const pilot = pilotOf(game.slot);
      await pilot.tick();
      publish(game.slot);
    }));
  }
  function wake() {
    const needed = openSlot != null || games.some(active);
    if (needed && !timer) timer = setInterval(() => { wake(); tick().catch(() => {}); }, TICK_MS);
    if (!needed && timer) { clearInterval(timer); timer = null; }
    announce(null);   // tela fechada com o piloto ligado também apaga o aviso
  }

  if (lock) lock.join({
    name: 'codex', label: () => 'piloto do Codex',
    running: (slot) => { const game = games.find((item) => item.slot === slot); return !!(game && game._codex && game._codex.running); },
    idle: (slot, characterId) => { const game = games.find((item) => item.slot === slot), value = saved[characterId]; return !(game && game._codex && !game._codex.idle()) && !(value && value.kept && Object.keys(value.kept).length); },
    stop: (slot, reason) => { const pilot = pilotOf(slot); if (pilot) pilot.stop(reason, 'info'); wake(); },
  });

  wake();
  return {
    wake,
    async open(slot) {
      const target = games.some((game) => game.slot === slot) ? slot : games.length ? games[0].slot : null;
      if (target !== openSlot) detailId = null;
      openSlot = target; wake();
      if (openSlot != null) await pilotOf(openSlot).tick();
      return payload(openSlot);
    },
    close() { openSlot = null; detailId = null; wake(); },
    detail(id) { detailId = typeof id === 'string' && id !== detailId ? id : null; return payload(openSlot); },
    toggleLine(slot, id, on) {
      const pilot = pilotOf(slot);
      if (!pilot || !pilot.world || !pilot.characterId || !pilot.world.catalog.collections.some((collection) => collection.id === id)) return payload(slot);
      pilot.lines = pilot.lines.filter((line) => line !== id);
      if (on === true) { pilot.lines.push(id); detailId = id; }   // marcar já mostra o que a linha vai usar
      store(pilot);
      return payload(slot);
    },
    setOptions(slot, value) {
      const pilot = pilotOf(slot);
      if (pilot && pilot.characterId) { pilot.options = normalizeOptions({ ...pilot.options, ...(value && typeof value === 'object' ? value : {}) }); store(pilot); }
      return payload(slot);
    },
    setRunning(slot, on) {
      const pilot = pilotOf(slot);
      if (pilot && on === true && pilot.state && (pilot.lines.length || pilot.options.deliverOthers)) { if (lock) lock.take('codex', slot, 'piloto do Codex'); pilot.start(); }
      else if (pilot && on !== true) pilot.stop('Você desligou o piloto.', 'info');
      wake();
      return payload(slot);
    },
    payload, tick,
    dispose() { if (timer) clearInterval(timer); timer = null; },
  };
}

module.exports = { createCodexService, entryTitle, entryText, lineName, lineBonusText, entryBonusText, ELEMENT_LINE };
