'use strict';

// Regras do Codex, sem tela e sem jogo: recebe o catálogo e o estado da conta, e diz o próximo passo.

const ESSENCES = ['Comum', 'Incomum', 'Raro', 'Ultra raro', 'Legendary', 'Mythic'];
const DUST = 'stone_dust';
const MEDAL = /^medal_([a-z0-9]+?)(_shiny)?_(bronze|silver|gold|diamond)$/;
const MEDAL_GRADES = ['bronze', 'silver', 'gold', 'diamond'];
const GRADE_NAMES = { bronze: 'bronze', silver: 'prata', gold: 'ouro', diamond: 'diamante' };
const UNSURE = 'Dá para fazer uma medalha combinando, mas o jogo não garante 100% de chance agora. Não vou combinar.';
const COMBINE_MAX = 10;       // teto do jogo de combinações por pedido
const HUNT_TIERS = ['low', 'mid', 'medium', 'high', 'elite'];
const STONE_TYPES = {
  fire: 'fire', water: 'water', leaf: 'grass', thunder: 'electric', venom: 'poison', feather: 'flying',
  cocoon: 'bug', heart: 'normal', enigma: 'psychic', ice: 'ice', earth: 'ground', rock: 'rock',
  ghost: 'ghost', crystal: 'dragon', punch: 'fighting', fairy: 'fairy', metal: 'steel', darkness: 'dark',
};
const DEFAULT_OPTIONS = Object.freeze({ maxLevel: 100, allowShiny: true, allowElite: true, useDepot: false, deliverOthers: true, refineOthers: 10, combineOthers: true });
const BREAK_MAX = 10000;      // teto do jogo por pedido de quebra
const COMBINE_CHANCE = 0.1;    // nas desmarcadas, só junta medalhas para um refino com pelo menos esta chance
const BREAK_YIELD = [1, 3];   // cada stone rende de 1 a 3 de pó
// Materiais do Hazard (Mewtwo): não caem em nenhuma hunt que o piloto usa.
const NOT_HUNTED = new Set(['training_essence', 'essence_stone_uncommon', 'essence_stone_rare', 'bottle_cap']);

function normalizeOptions(value) {
  const input = value && typeof value === 'object' ? value : {};
  const level = Math.round(Number(input.maxLevel)), refine = Math.round(Number(input.refineOthers));
  return {
    maxLevel: Number.isFinite(level) && level >= 1 ? Math.min(level, 9999) : DEFAULT_OPTIONS.maxLevel,
    allowShiny: input.allowShiny !== false,
    allowElite: input.allowElite !== false,
    useDepot: input.useDepot === true,
    deliverOthers: input.deliverOthers !== false,
    refineOthers: Number.isFinite(refine) && input.refineOthers !== null ? Math.max(0, Math.min(10, refine)) : DEFAULT_OPTIONS.refineOthers,   // até que refino ir com as medalhas das desmarcadas; 0 = não refina
    combineOthers: input.combineOthers !== false,
  };
}

function speciesKey(name) {
  return String(name || '').replace(/♀/g, 'f').replace(/♂/g, 'm').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function count(map, key) {
  const value = map && Object.prototype.hasOwnProperty.call(map, key) ? Number(map[key]) : 0;
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
function parseMedal(id) {
  const match = MEDAL.exec(String(id || ''));
  return match ? { species: match[1], shiny: !!match[2], grade: match[3] } : null;
}

const medalId = (species, shiny, grade) => `medal_${species}${shiny ? '_shiny' : ''}_${grade}`;
// null = não é medalha.
function medalName(id, names) {
  const medal = parseMedal(id);
  return medal && `Medalha de ${names && names[medal.species] || medal.species[0].toUpperCase() + medal.species.slice(1)} (${GRADE_NAMES[medal.grade]}${medal.shiny ? ', shiny' : ''})`;
}

// Medalhas e relíquias se refinam; stones e loot comum só pedem quantidade.
function itemOf(entry) { return entry.kind === 'medal' ? entry.medal : entry.kind === 'item' ? entry.item : null; }
function targetOf(entry) {
  const level = entry.minLevel;
  return Number.isSafeInteger(level) && level >= 1 && level <= 10 ? level : 0;
}
function quantityOf(entry) { return entry.kind === 'item' ? Math.max(1, Math.floor(Number(entry.qty) || 1)) : 1; }

// "item+3": 2  ->  { item: { 3: 2 } }
function refinedStacks(bagRefined) {
  const stacks = {};
  for (const key of Object.keys(bagRefined || {})) {
    const at = key.lastIndexOf('+');
    const level = Number(key.slice(at + 1));
    const units = count(bagRefined, key);
    if (at <= 0 || !Number.isSafeInteger(level) || level < 1 || !units) continue;
    const item = key.slice(0, at);
    (stacks[item] || (stacks[item] = {}))[level] = units;
  }
  return stacks;
}

function refinePlan(refine, from, to) {
  const chances = refine && refine.chances || [];
  const costs = refine && refine.dustCost || [];
  let chance = 1, dust = 0;
  for (let level = from; level < to; level++) { chance *= chances[level] || 0; dust += costs[level] || 0; }
  return { chance, dust, nextDust: from < to ? costs[from] || 0 : 0 };
}

// ---- de onde vem cada coisa ----
// sources: tabela do próprio jogo, { item: ['Especie', 'Especie*'] } (* = só no abate de shiny). Quando ela conhece o item, vale só ela.
function buildIndex(catalog, species, hunts, observed, sources) {
  const names = {}, info = {};
  for (const [name, data] of Object.entries(species || {})) { names[speciesKey(name)] = name; info[speciesKey(name)] = data || {}; }

  const bySpecies = {}, huntSpecies = {};
  for (const hunt of hunts || []) {
    if (!hunt || !hunt.id || !Array.isArray(hunt.species)) continue;
    huntSpecies[hunt.id] = hunt.species.map(speciesKey);
    if (hunt.species.length !== 1) continue;
    if (hunt.type && hunt.type !== 'hunt') continue;
    const key = speciesKey(hunt.species[0]);
    (bySpecies[key] || (bySpecies[key] = [])).push({ id: hunt.id, name: hunt.name || hunt.id, tier: hunt.tier || '', elite: hunt.eliteMinLevel != null || hunt.tier === 'elite', species: key });
  }

  const items = {}, known = sources || {};
  const official = (item) => Object.prototype.hasOwnProperty.call(known, item);
  const add = (item, key, shiny, weight, fromTable) => {
    if (!names[key] || (official(item) && !fromTable)) return;
    const list = items[item] || (items[item] = []);
    const same = list.find((source) => source.species === key && source.shiny === shiny);
    if (same) same.weight = Math.max(same.weight, weight); else list.push({ species: key, shiny, weight });
  };
  for (const [item, list] of Object.entries(known)) for (const entry of list) {
    const shiny = entry.endsWith('*'), key = speciesKey(entry);
    const loot = (info[key] && Array.isArray(info[key].dexLoot) ? info[key].dexLoot : []).find((drop) => String(drop.item || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_') === item);
    add(item, key, shiny, (shiny ? 0 : 10) + (loot ? Math.min(50, Number(loot.chance) || 0) : 0), true);
  }
  for (const collection of catalog && catalog.collections || []) {
    const exclusive = /^(loot|expedition|reliquary)_/.exec(collection.id);
    if (!exclusive) continue;
    for (const entry of collection.entries) {
      if (entry.kind !== 'item') continue;
      const tail = exclusive[1] === 'expedition' ? collection.id.slice('expedition_'.length) : entry.id.slice(collection.id.length + 1);
      add(entry.item, speciesKey(tail), exclusive[1] === 'reliquary', 100);
    }
  }
  for (const [key, data] of Object.entries(info)) {
    for (const loot of Array.isArray(data.dexLoot) ? data.dexLoot : []) {
      const item = String(loot && loot.item || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_');
      if (item) add(item, key, false, Math.min(50, Number(loot.chance) || 0));
    }
  }
  for (const [item, list] of Object.entries(observed || {})) {
    for (const name of Array.isArray(list) ? list : []) if (!(items[item] || []).some((source) => source.species === speciesKey(name))) add(item, speciesKey(name), false, 0.05);
  }
  for (const [stone, type] of Object.entries(STONE_TYPES)) {
    const item = stone + '_stone';
    if ((items[item] || []).length) continue;
    for (const [key, data] of Object.entries(info)) if ((data.types || []).includes(type)) add(item, key, false, 0.01);
  }
  for (const list of Object.values(items)) list.sort((a, b) => b.weight - a.weight || a.species.localeCompare(b.species));
  return { names, info, bySpecies, huntSpecies, items };
}

function huntRank(hunt) { const at = HUNT_TIERS.indexOf(hunt.tier); return (hunt.elite ? 100 : 0) + (at < 0 ? 50 : at); }
function huntsOf(index, keys, options, mode) {
  const list = [];
  for (const key of keys) {
    const hunts = (index.bySpecies[key] || []).filter((hunt) => mode === 'elite' ? hunt.elite : true)
      .filter((hunt) => options.allowElite || !hunt.elite).sort((a, b) => huntRank(a) - huntRank(b));
    if (hunts.length) list.push(mode === 'elite' ? hunts[0] : hunts.find((hunt) => !hunt.elite) || hunts[0]);
  }
  return list;
}

// ---- Pokémon ----
// Do pior para o melhor, na ordem do próprio jogo.
const SHINY_TIERS = ['T10', 'T9', 'T8', 'T7', 'T6', 'T5', 'T4', 'T3', 'T2', 'T1', 'UR', 'Legend', 'Mitico'];
function rankOfTier(tier) { const at = SHINY_TIERS.indexOf(tier); return at < 0 ? null : at; }
function shinyRank(tiers, key, index) { return rankOfTier(tiers && (tiers[index.names[key]] || tiers[key])); }
// Regra do dono: shiny acima deste tier nunca é gasto sozinho. Tier desconhecido também não.
const MAX_SHINY = 'T3';
function shinyTooGood(tiers, key, index) { const rank = shinyRank(tiers, key, index); return rank === null || rank > rankOfTier(MAX_SHINY); }
function acceptedEssences(req) {
  const list = Array.isArray(req.acceptedEssences) ? req.acceptedEssences.filter((value) => typeof value === 'string') : [];
  return list.includes(req.essence) ? list : [req.essence, ...list];
}
function wantsShiny(req) { return req.shiny === true || req.shinyMinTier !== undefined; }
function speciesFits(req, key, index, shiny, shinyTiers) {
  const data = index.info[key];
  if (!data) return false;
  if (req.species !== undefined && data !== index.info[speciesKey(req.species)]) return false;
  if (req.type !== undefined && !(data.types || []).includes(req.type)) return false;
  const rank = shiny ? shinyRank(shinyTiers, key, index) : null;
  if (req.shinyMinTier !== undefined) {
    const min = rankOfTier(req.shinyMinTier), max = req.shinyMaxTier === undefined ? Infinity : rankOfTier(req.shinyMaxTier);
    if (rank === null || min === null || max === null || rank < min || rank > max) return false;
  }
  if (req.minTier !== undefined) {
    if (shiny ? rank === null || rank < SHINY_TIERS.indexOf(`T${req.minTier}`) : !(typeof data.tier === 'number' && data.tier <= req.minTier)) return false;
  }
  return true;
}
function monFits(req, mon, index, shinyTiers) {
  if (!acceptedEssences(req).includes(mon.essence)) return false;
  if (wantsShiny(req) && mon.shiny !== true) return false;
  return speciesFits(req, mon.key, index, mon.shiny === true, shinyTiers);
}
// Motivo para nunca entregar nem refinar este Pokémon sozinho; null = pode usar.
function protectedReason(mon, req, options, savedTeams) {
  if (mon.inParty || mon.active) return 'está no time';
  if (mon.locked) return 'trancado';
  if (mon.guildLoanId != null) return 'emprestado';
  if (Number(mon.stars) > 0) return 'tem estrela';
  if (mon.workerProfession) return 'é trabalhador';
  if (mon.held) return 'tem item equipado';
  if (savedTeams.has(mon.uid)) return 'está em time salvo';
  if (/^torre-/i.test(String(mon.species))) return 'é Mega da Torre';   // é assim que o jogo nomeia os Megas
  if (mon.shiny === true && !(options.allowShiny && wantsShiny(req))) return 'é shiny';
  if (Number(mon.boost) > 0 || mon.tm || mon.spellForge) return 'tem melhoria';
  if (Number(mon.level) > options.maxLevel) return `passa do nível ${options.maxLevel}`;
  return null;
}
function cheapestFirst(a, b) {
  const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  return number(a.sellValue) - number(b.sellValue) || number(a.level) - number(b.level) || number(a.potential) - number(b.potential) || a.uid - b.uid;
}

// ---- situação de cada espaço ----
function prepare(world, state, options) {
  const keyed = (list) => (list || []).filter((mon) => mon && mon.uid != null).map((mon) => ({ ...mon, key: speciesKey(mon.species) }));
  const box = keyed(state.box), depot = keyed(state.depot);
  return {
    catalog: world.catalog, index: world.index, shinyTiers: world.shinyTiers || null,
    options: normalizeOptions(options),
    registered: state.registered || {}, bag: state.bag || {}, stash: state.stash || {},
    refined: refinedStacks(state.bagRefined), locks: new Set(state.bagLocks || []), savedTeams: new Set(state.savedTeams || []),
    box, depot, ownCount: new Set([...box, ...depot].filter((mon) => mon.guildLoanId == null).map((mon) => mon.uid)).size,
    partyUids: new Set((state.party || []).map((mon) => mon && mon.uid)), autoSell: state.autoSell || {}, pauseWildCatch: state.pauseWildCatch === true, pauseShinyCatch: state.pauseShinyCatch === true,
    stones: world.stones || [], combine: state.combine || null, bound: state.bagBound || {}, reserved: state.bagReserved || {},
  };
}
// O jogo guarda nível + 1: ausente = não registrado, 1 = registrado em +0.
function registeredLevel(ctx, entry) { const value = Number(ctx.registered[entry.id]) || 0; return value > 0 ? value - 1 : null; }
// As linhas em que não falta registrar mais nada.
function doneLines(world, state, lineIds) {
  const ctx = { registered: state.registered || {} }, byId = new Map((world.catalog.collections || []).map((collection) => [collection.id, collection]));
  return lineIds.filter((id) => { const line = byId.get(id); return !!line && line.entries.length > 0 && line.entries.every((entry) => isDone(ctx, entry)); });
}
function isDone(ctx, entry) { const level = registeredLevel(ctx, entry); return level !== null && level >= targetOf(entry); }

function keepReason(ctx, mon, req) {
  return ctx.partyUids.has(mon.uid) ? 'está no time' : protectedReason(mon, req, ctx.options, ctx.savedTeams)
    || (mon.shiny === true && shinyTooGood(ctx.shinyTiers, mon.key, ctx.index) ? `é shiny acima de ${MAX_SHINY}` : null);
}
// Quanto vale a espécie, do pior para o melhor: shiny pelo tier do shiny; os outros pelo tier da espécie (10 é o pior). Lendários não têm tier: ficam por último.
function worth(ctx, mon) {
  if (mon.shiny === true) return shinyRank(ctx.shinyTiers, mon.key, ctx.index);
  const tier = (ctx.index.info[mon.key] || {}).tier;
  return typeof tier === 'number' ? 10 - tier : 100;
}
// Sai sempre o de pior tier que a linha aceita, somando mochila e Depósito, mesmo que um melhor já esteja refinado.
// No mesmo tier: o que já está pronto (o menos refinado deles), depois o mais adiantado, depois o da mochila, depois o de menor valor.
function weakestMon(ctx, req, usable, target, taken) {
  const depot = ctx.options.useDepot && ctx.ownCount >= 2 ? ctx.depot.filter((mon) => !taken.has(mon.uid) && monFits(req, mon, ctx.index, ctx.shinyTiers) && !keepReason(ctx, mon, req)) : [];
  const all = [...usable.map((mon) => ({ mon, stored: false })), ...depot.map((mon) => ({ mon, stored: true }))].map((item) => ({ ...item, worth: worth(ctx, item.mon) }));
  const done = (item) => (item.mon.refine || 0) >= target, left = (item) => done(item) ? item.mon.refine - target : 100 - (item.mon.refine || 0);
  all.sort((a, b) => a.worth - b.worth || left(a) - left(b) || a.stored - b.stored || cheapestFirst(a.mon, b.mon));
  return all[0] || null;
}
function monView(ctx, entry, taken = new Set()) {
  const target = targetOf(entry), req = entry.mon;
  const view = { status: 'missing', target, have: 0, need: 1 };
  if (wantsShiny(req) && rankOfTier(req.shinyMinTier) > rankOfTier(MAX_SHINY)) return Object.assign(view, { status: 'manual', note: `Pede shiny ${req.shinyMinTier} ou melhor, e o piloto não usa shiny acima de ${MAX_SHINY}. Este fica para você.` });
  if (wantsShiny(req) && !ctx.options.allowShiny) return Object.assign(view, { status: 'manual', note: 'Pede shiny, e você desligou o uso de shiny.' });
  if (wantsShiny(req) && !ctx.shinyTiers) return Object.assign(view, { status: 'manual', note: 'Não consegui ler o tier dos shinies no jogo, então não vou gastar nenhum.' });
  const usable = [], blocked = [];
  for (const mon of ctx.box) {
    if (taken.has(mon.uid) || !monFits(req, mon, ctx.index, ctx.shinyTiers)) continue;
    const reason = keepReason(ctx, mon, req);
    if (reason || ctx.ownCount < 2) blocked.push({ mon, reason: reason || 'é o seu único Pokémon' }); else usable.push(mon);
  }
  view.have = usable.length;
  const pick = weakestMon(ctx, req, usable, target, taken);
  if (pick && pick.stored) return Object.assign(view, { status: 'depot', mon: pick.mon });
  if (pick) return Object.assign(view, (pick.mon.refine || 0) >= target ? { status: 'ready', mon: pick.mon } : { status: 'refine', mon: pick.mon, from: pick.mon.refine || 0 });
  if (!ctx.options.useDepot && ctx.depot.some((mon) => !taken.has(mon.uid) && monFits(req, mon, ctx.index, ctx.shinyTiers) && !keepReason(ctx, mon, req))) view.protectedNote = 'tem um no Depósito, que está fora do uso';
  if (blocked.length) view.protectedNote = `${blocked.length} serve${blocked.length > 1 ? 'm' : ''}, mas ${blocked[0].reason}`;
  return view;
}
// Por que os shinies que a pessoa tem não servem neste espaço, do melhor tier para o pior.
function refusedShinies(ctx, entry) {
  const req = entry.mon;
  if (entry.kind !== 'mon' || !wantsShiny(req) || !ctx.shinyTiers || !ctx.options.allowShiny) return [];
  const why = (mon, stored) => {
    const rank = shinyRank(ctx.shinyTiers, mon.key, ctx.index);
    if (!acceptedEssences(req).includes(mon.essence)) return `é ${mon.essence || 'de raridade desconhecida'}`;
    if (rank !== null && req.shinyMinTier !== undefined && rank < rankOfTier(req.shinyMinTier)) return `pior que ${req.shinyMinTier}`;
    if (rank !== null && req.shinyMaxTier !== undefined && rank > rankOfTier(req.shinyMaxTier)) return `melhor que ${req.shinyMaxTier}`;
    if (req.type !== undefined && !((ctx.index.info[mon.key] || {}).types || []).includes(req.type)) return 'é de outro tipo';
    if (!monFits(req, mon, ctx.index, ctx.shinyTiers)) return 'não serve aqui';
    return keepReason(ctx, mon, req) || (stored && !ctx.options.useDepot ? 'o uso do Depósito está desligado' : null);
  };
  return [...ctx.box.map((mon) => ({ mon, reason: mon.shiny === true && why(mon, false) })), ...ctx.depot.map((mon) => ({ mon, reason: mon.shiny === true && why(mon, true) }))]
    .filter((item) => item.reason).sort((a, b) => shinyRank(ctx.shinyTiers, b.mon.key, ctx.index) - shinyRank(ctx.shinyTiers, a.mon.key, ctx.index) || a.mon.uid - b.mon.uid);
}
function unitView(ctx, item, need, target) {
  const base = count(ctx.bag, item), stacks = ctx.refined[item] || {}, stash = count(ctx.stash, item);
  let ready = target === 0 ? base : 0, best = null;
  for (let level = 1; level <= 10; level++) {
    const units = stacks[level] || 0;
    if (!units) continue;
    if (level >= target) ready += units; else best = { level, units };
  }
  if (!best && target > 0 && base) best = { level: 0, units: base };
  const view = { status: 'missing', item, target, need, have: ready, stash, raw: best ? best.units : 0 };
  if (ctx.locks.has(item)) return Object.assign(view, ready + base > 0 ? { status: 'locked', note: 'Item trancado na Mochila.' } : {});
  if (ready >= need) return Object.assign(view, { status: 'ready' });
  if (target > 0 && best) return Object.assign(view, { status: 'refine', from: best.level, units: best.units, amount: Math.min(best.units, need - ready) });
  if (target > 0 && stash) return Object.assign(view, { status: 'stash', amount: Math.min(stash, need - ready) });
  return view;
}
// ---- combinar medalhas ----
// ctx.combine = { size, steps: { bronze: 'silver', … } }, lido do jogo, só com os graus em que a chance é 100% e não custa ouro. null = não combina.
// Unidades sem refino que o jogo aceita: as presas e as reservadas ficam de fora, pela mesma conta da tela dele. kept = as que outro espaço vai usar.
function spareMedals(ctx, item, kept) {
  if (ctx.locks.has(item)) return { total: 0, bag: 0 };
  const inBag = count(ctx.bag, item), inStash = count(ctx.stash, item), bound = count(ctx.bound, item), boundStash = Math.min(bound, inStash);
  const bag = Math.max(0, inBag - Math.min(inBag, bound - boundStash) - count(ctx.reserved, item)), all = bag + inStash - boundStash;
  const total = Math.max(0, all - Math.max(0, (kept[item] || 0) - (inBag + inStash - all)));
  return { total, bag: Math.min(bag, total) };
}
// Como fazer uma unidade deste item com as medalhas de grau menor, em cadeia se precisar. O passo devolvido é sempre o que dá para fazer já.
function combinePlan(ctx, item, kept) {
  const rule = ctx.combine, medal = parseMedal(item);
  if (!rule || !medal) return null;
  const uses = [];
  let to = item, units = 1;
  for (let at = MEDAL_GRADES.indexOf(medal.grade) - 1; at >= 0; at--) {
    // Se o que sai da combinação está trancado na Mochila, não daria para usar.
    if (rule.steps[MEDAL_GRADES[at]] !== MEDAL_GRADES[at + 1] || ctx.locks.has(to)) return null;
    const lower = medalId(medal.species, medal.shiny, MEDAL_GRADES[at]), need = units * rule.size, spare = spareMedals(ctx, lower, kept);
    if (spare.total) uses.push({ item: lower, units: Math.min(need, spare.total) });
    if (spare.total >= need) {
      const groups = Math.min(units, COMBINE_MAX);
      return { item: lower, to, groups, size: rule.size, withdraw: Math.max(0, groups * rule.size - spare.bag), makes: item, uses };
    }
    to = lower; units = need - spare.total;
  }
  return null;
}
// Esta medalha, seja de que grau for, é de uma espécie que o espaço de "qualquer medalha" aceita?
const anyMedalFits = (ctx, want, medal) => medal.shiny === !!want.shiny && speciesFits({ minTier: want.minTier }, medal.species, ctx.index, medal.shiny, ctx.shinyTiers) && !(medal.shiny && shinyTooGood(ctx.shinyTiers, medal.species, ctx.index));
// Para "qualquer medalha", usa a da pior espécie que serve.
function anyCombinePlan(ctx, want, kept) {
  if (!ctx.combine) return null;
  const { index } = ctx, species = new Set();
  for (const item of new Set([...Object.keys(ctx.bag), ...Object.keys(ctx.stash)])) {
    const medal = parseMedal(item);
    if (medal && anyMedalFits(ctx, want, medal)) species.add(medal.species);
  }
  const goodness = (key) => want.shiny ? shinyRank(ctx.shinyTiers, key, index) : -(index.info[key].tier || 0);
  return [...species].sort((a, b) => goodness(a) - goodness(b) || a.localeCompare(b)).map((key) => combinePlan(ctx, medalId(key, !!want.shiny, want.grade), kept)).find(Boolean) || null;
}
// Só depois de ver todos os espaços: o que já está indo para um deles não vira material de outro.
const ALL_STEPS = { bronze: 'silver', silver: 'gold', gold: 'diamond' };
function addCombines(ctx, views) {
  const kept = {}, keep = (item, units) => { kept[item] = (kept[item] || 0) + units; }, sure = { ...ctx, combine: { size: ctx.combine ? ctx.combine.size : 4, steps: ALL_STEPS } };
  const planFor = (from, entry) => entry.kind === 'medal' ? combinePlan(from, entry.medal, kept) : anyCombinePlan(from, entry.anyMedal, kept);
  for (const [entry, view] of views) if (view.status === 'waiting' && entry.kind === 'medal') keep(entry.medal, 1);
  for (const view of views.values()) if (view.item && (['refine', 'stash'].includes(view.status) || (view.status === 'ready' && !view.target))) keep(view.item, view.need || 1);
  for (const [entry, view] of views) {
    if (view.status !== 'missing' || (entry.kind !== 'medal' && entry.kind !== 'anyMedal')) continue;
    const plan = planFor(ctx, entry);
    if (!plan && planFor(sure, entry)) { view.unsure = true; continue; }   // teria as medalhas, mas o jogo não garante a combinação
    if (plan) { view.combine = plan; for (const use of plan.uses) keep(use.item, use.units); continue; }
    const medal = parseMedal(entry.medal), at = medal ? MEDAL_GRADES.indexOf(medal.grade) - 1 : -1;
    if (at < 0 || !ctx.combine || ctx.locks.has(entry.medal) || ctx.combine.steps[MEDAL_GRADES[at]] !== medal.grade) continue;
    const lower = medalId(medal.species, medal.shiny, MEDAL_GRADES[at]), { total } = spareMedals(ctx, lower, kept);
    if (total) view.toward = { item: lower, have: total, need: ctx.combine.size };
  }
}
function entryView(ctx, entry, taken) {
  const level = registeredLevel(ctx, entry), target = targetOf(entry);
  if (isDone(ctx, entry)) return { status: 'done', target, level };
  if (entry.kind === 'mon') return monView(ctx, entry, taken);
  if (entry.kind === 'anyMedal') {
    let best = null;
    const order = { ready: 0, refine: 1, stash: 2, locked: 3, missing: 4 };
    for (const item of new Set([...Object.keys(ctx.bag), ...Object.keys(ctx.refined), ...Object.keys(ctx.stash)])) {
      const medal = parseMedal(item);
      if (!medal || medal.grade !== entry.anyMedal.grade || !anyMedalFits(ctx, entry.anyMedal, medal)) continue;
      const view = unitView(ctx, item, 1, target);
      if (!best || order[view.status] < order[best.status] || (view.status === 'refine' && best.status === 'refine' && view.from > best.from)) best = view;
    }
    return best || { status: 'missing', target, need: 1, have: 0 };
  }
  if (entry.after && registeredLevel(ctx, { id: entry.after }) === null) return { status: 'waiting', target, need: quantityOf(entry), have: 0, note: 'Falta o degrau anterior.' };
  const view = unitView(ctx, itemOf(entry), quantityOf(entry), target);
  // Sem refino, o próprio jogo completa com o que está no stash.
  if (target === 0 && view.status === 'missing') { view.have += view.stash; if (view.have >= view.need) view.status = 'ready'; }
  return view;
}

// O jogo pôs espaços do Smeargle em linhas de medalha que já existiam: quem tinha a linha completa continua com ela completa.
const LATE_ENTRY = /\.smeargle(?:_(?:bronze|silver|gold|diamond))?$/;
const LATE_MARK = 'gf.2026-10-15';
function lineComplete(ctx, collection, entries) {
  if (!entries.length) return false;
  const missing = entries.filter(({ view }) => view.status !== 'done');
  if (!missing.length) return true;
  if (missing.length === entries.length || !missing.every(({ entry }) => LATE_ENTRY.test(entry.id))) return false;
  return ctx.registered[LATE_MARK] ? !!ctx.registered[`gf.${collection.id}`] : true;
}
// Dá para entregar sem caçar nem refinar: já está na mochila, no Stash (o jogo usa direto) ou no Depósito.
function canDeliver(view) {
  return view.status === 'ready' || (view.status === 'depot' && !!view.mon && (view.mon.refine || 0) >= view.target);
}
// Quantas espécies cabem no espaço: quem aceita menos escolhe primeiro, para o "qualquer um" não levar o único que servia no outro.
function openness(ctx, entry) {
  if (entry.kind !== 'mon') return -1;
  if (entry.mon.species !== undefined) return 0;
  return Object.keys(ctx.index.info).filter((key) => speciesFits(entry.mon, key, ctx.index, wantsShiny(entry.mon), ctx.shinyTiers)).length * acceptedEssences(entry.mon).length;
}
const byOpenness = (ctx, entries) => entries.map((entry) => ({ entry, open: openness(ctx, entry) })).sort((a, b) => a.open - b.open).map((item) => item.entry);
// Linhas marcadas são vistas juntas: cada Pokémon serve para um espaço só.
function lineViews(ctx, collections) {
  const taken = new Set(), views = new Map();
  for (const entry of byOpenness(ctx, collections.flatMap((collection) => collection.entries))) {
    const view = entryView(ctx, entry, taken);
    if (entry.kind === 'mon' && view.mon) taken.add(view.mon.uid);
    views.set(entry, view);
  }
  addCombines(ctx, views);
  return collections.map((collection) => lineOf(ctx, collection, views));
}
function lineView(ctx, collection) { return lineViews(ctx, [collection])[0]; }
function lineOf(ctx, collection, views) {
  const entries = collection.entries.map((entry) => ({ entry, view: views.get(entry) }));
  const done = entries.filter(({ view }) => view.status === 'done').length;
  return { id: collection.id, bonus: collection.bonus, entries, done, total: entries.length, complete: lineComplete(ctx, collection, entries),
    started: collection.entries.some((entry) => registeredLevel(ctx, entry) !== null), ready: entries.some(({ view }) => canDeliver(view)) };
}

// ---- o que buscar ----
function essenceIndex(essence) { return ESSENCES.indexOf(essence); }
function huntNeed(ctx, entry, view) {
  if (view.status !== 'missing' && view.status !== 'refine') return null;
  const { index, options } = ctx;
  if (entry.kind === 'mon') {
    const req = entry.mon;
    if (wantsShiny(req) ? ctx.pauseShinyCatch : ctx.pauseWildCatch) return { blocked: 'A captura está pausada no jogo.' };
    const filter = ctx.autoSell.filter, sell = filter && filter.essence;
    if (sell && sell.enabled && !(filter.potential && filter.potential.enabled) && !wantsShiny(req) && acceptedEssences(req).every((essence) => essenceIndex(essence) >= 0 && essenceIndex(essence) < essenceIndex(sell.minEssence))) {
      return { blocked: `A venda automática do jogo vende Pokémon abaixo de ${sell.minEssence}, e esta linha precisa deles.` };
    }
    const keys = req.species !== undefined ? [speciesKey(req.species)]
      : Object.keys(index.bySpecies).filter((key) => speciesFits(req, key, index, wantsShiny(req), ctx.shinyTiers) && !(wantsShiny(req) && shinyTooGood(ctx.shinyTiers, key, index)));
    return { hunts: huntsOf(index, keys, options, 'any').sort((a, b) => huntRank(a) - huntRank(b)), any: req.species === undefined && req.type === undefined && req.minTier === undefined && !wantsShiny(req) };
  }
  const item = itemOf(entry);
  if (item && (ctx.autoSell.items || []).includes(item)) return { blocked: 'A venda automática do jogo está vendendo este item.' };
  const medal = entry.kind === 'medal' ? parseMedal(item) : null;
  if (medal || entry.kind === 'anyMedal') {
    const grade = medal ? medal.grade : entry.anyMedal.grade;
    const keys = medal ? [medal.species] : Object.keys(index.bySpecies).filter((key) => speciesFits({ minTier: entry.anyMedal.minTier }, key, index, entry.anyMedal.shiny, ctx.shinyTiers) && !(entry.anyMedal.shiny && shinyTooGood(ctx.shinyTiers, key, index)));
    const elite = grade === 'gold' || grade === 'diamond';
    if (elite && !options.allowElite) return { blocked: 'Medalha de ouro e diamante só cai em hunt de elite, que está desligada.' };
    return { hunts: huntsOf(index, keys, options, elite ? 'elite' : 'any') };
  }
  return itemHunts(index, item, options);
}
// Para shiny, fica só nas hunts do pior tier que a linha aceita; sobe de tier quando nenhuma delas abre.
function weakestHunts(ctx, entry, hunts) {
  if (!(entry.kind === 'mon' ? wantsShiny(entry.mon) : entry.kind === 'anyMedal' && entry.anyMedal.shiny)) return hunts;
  const rank = (hunt) => shinyRank(ctx.shinyTiers, hunt.species, ctx.index), worst = Math.min(...hunts.map(rank));
  return hunts.filter((hunt) => rank(hunt) === worst);
}
// Abate normal primeiro; se o item só cai de shiny, avisa que é questão de sorte.
function itemHunts(index, item, options) {
  const sources = index.items[item] || [];
  const normal = huntsOf(index, sources.filter((source) => !source.shiny).map((source) => source.species), options, 'any');
  return normal.length ? { hunts: normal } : { hunts: huntsOf(index, sources.map((source) => source.species), options, 'any'), shinyOnly: sources.length > 0 };
}

// ---- Pó de Pedra: quebra as stones que sobram, menos os tipos que as linhas marcadas ainda pedem ----
function openEntries(ctx, lineIds) {
  const marked = new Set(lineIds), open = [];
  for (const collection of ctx.catalog.collections || []) if (marked.has(collection.id)) for (const entry of collection.entries) if (!isDone(ctx, entry)) open.push(entry);
  return open;
}
function spareStones(ctx, entries) {
  const reserved = new Set(entries.map(itemOf).filter(Boolean)), stones = {};
  let total = 0;
  for (const id of ctx.stones) {
    if (reserved.has(id) || ctx.locks.has(id)) continue;
    const units = Math.min(count(ctx.bag, id) + count(ctx.stash, id), BREAK_MAX - total);
    if (units > 0) { stones[id] = units; total += units; }
  }
  return { stones, total, reserved };
}

// ---- ajustes do jogo que atrapalham a linha ----
// kept guarda o que era do jogador; sem linha aberta (entries vazio), tudo volta a ser como era.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Uma captura nesta hunt serve para este espaço? Só esses espaços contam para mexer na venda e na captura de Pokémon.
function caughtAt(ctx, entry, hunt) {
  const req = entry.mon, shiny = wantsShiny(req);
  if (!shiny && req.species === undefined && req.type === undefined && req.minTier === undefined) return true;
  return (ctx.index.huntSpecies[hunt] || []).some((key) => speciesFits(req, key, ctx.index, shiny, ctx.shinyTiers) && !(shiny && shinyTooGood(ctx.shinyTiers, key, ctx.index)));
}
// O estado como fica depois que o piloto ajustar o jogo: a hunt é escolhida assim, e o ajuste vem em seguida. O que não deu para mudar (blocks) conta como está.
function afterSettings(state, blocks = {}) {
  const sell = state.autoSell || {}, can = (key) => !blocks['setting:' + key];
  return { ...state, autoSell: { items: can('items') ? [] : sell.items, filter: can('filter') ? null : sell.filter },
    pauseWildCatch: state.pauseWildCatch === true && !can('pauseWildCatch'), pauseShinyCatch: state.pauseShinyCatch === true && !can('pauseShinyCatch') };
}
function wantedSettings(ctx, entries, hunt) {
  const items = new Set(entries.map(itemOf).filter(Boolean));
  if (entries.some((entry) => targetOf(entry) > 0)) { items.add(DUST); for (const id of ctx.stones) items.add(id); }
  for (const item of ctx.autoSell.items || []) {
    const medal = parseMedal(item);
    // As de grau menor também contam: juntando, viram a que a linha pede.
    const feeds = (shiny, grade) => shiny === medal.shiny && (grade === medal.grade || (!!ctx.combine && MEDAL_GRADES.indexOf(medal.grade) < MEDAL_GRADES.indexOf(grade)));
    if (medal && entries.some((entry) => {
      const want = entry.kind === 'medal' ? parseMedal(entry.medal) : null;
      return want ? want.species === medal.species && feeds(want.shiny, want.grade) : entry.kind === 'anyMedal' && feeds(entry.anyMedal.shiny, entry.anyMedal.grade);
    })) items.add(item);
  }
  const mons = entries.filter((entry) => entry.kind === 'mon' && caughtAt(ctx, entry, hunt)).map((entry) => entry.mon);
  const common = mons.filter((req) => !wantsShiny(req));
  const essences = common.flatMap(acceptedEssences).map(essenceIndex).filter((at) => at >= 0);
  const tiers = common.map((req) => req.species === undefined ? null : (ctx.index.info[speciesKey(req.species)] || {}).tier).filter((tier) => tier !== undefined);
  return { items, essence: essences.length ? Math.min(...essences) : null, wild: common.length > 0, shiny: ctx.options.allowShiny && mons.some(wantsShiny),
    tier: !common.length ? undefined : tiers.includes(null) ? null : Math.max(...tiers), rotation: entries.length > 0 };
}
function wantedFilter(original, essence) {
  const selling = original && ((original.essence && original.essence.enabled) || (original.potential && original.potential.enabled));
  if (!selling || essence === null) return original;
  // O jogo só vende quem bate em TODOS os critérios ligados: baixar o de essência já protege o que a linha pede.
  if (essence === 0) return { ...original, essence: { ...original.essence, enabled: false }, potential: { ...original.potential, enabled: false } };
  const current = original.essence.enabled ? essenceIndex(original.essence.minEssence) : ESSENCES.length;
  return current <= essence ? original : { ...original, essence: { enabled: true, minEssence: ESSENCES[essence] } };
}
// hunt = onde o piloto está ou para onde vai: a venda de itens vale para todas as linhas marcadas; a de Pokémon, só para o que essa hunt dá.
function settingsStep(world, state, lineIds, rawOptions, kept, blocks = {}, hunt = state.hunt) {
  const ctx = prepare(world, state, rawOptions), want = wantedSettings(ctx, openEntries(ctx, lineIds), hunt), next = { ...kept };
  const selling = state.autoSell && state.autoSell.items || [], removed = kept.items || [];
  if (!blocks['setting:items']) {
    const off = selling.filter((item) => want.items.has(item)), on = removed.filter((item) => !want.items.has(item) && !selling.includes(item));
    if (off.length) return { type: 'setting', key: 'items', items: off, on: false, restore: false, kept: { ...next, items: [...new Set([...removed, ...off])] } };
    if (on.length) return { type: 'setting', key: 'items', items: on, on: true, restore: true, kept: { ...next, items: removed.filter((item) => !on.includes(item)) } };
  }
  const goals = {
    filter: (original) => wantedFilter(original, want.essence),
    pauseWildCatch: (original) => original && !want.wild, pauseShinyCatch: (original) => original && !want.shiny,
    catchMaxTier: (original) => original === null || want.tier === undefined ? original : want.tier === null ? null : Math.max(original, want.tier),
    rotation: (original) => original && !want.rotation,
  };
  const values = { filter: state.autoSell && state.autoSell.filter, pauseWildCatch: state.pauseWildCatch, pauseShinyCatch: state.pauseShinyCatch, catchMaxTier: state.catchMaxTier, rotation: state.rotation };
  for (const [key, goal] of Object.entries(goals)) {
    const current = values[key], old = kept[key];
    if (current === undefined || (key === 'filter' && !current) || blocks['setting:' + key]) continue;
    // Se o valor não é o que o piloto deixou, foi o jogador que mudou: passa a ser o novo original.
    const original = old && same(current, old.applied) ? old.original : current, value = goal(original);
    if (same(value, current)) continue;
    const step = { type: 'setting', key, value, restore: same(value, original), kept: { ...next } };
    if (step.restore) delete step.kept[key]; else step.kept[key] = { original, applied: value };
    return step;
  }
  return null;
}

// ---- peças do próximo passo, usadas também para montar a fila ----
// open = o que falta, na ordem das linhas marcadas; now = o mesmo, começando por quem aceita menos espécies.
function openSlots(ctx, lineIds) {
  const byId = new Map((ctx.catalog.collections || []).map((collection) => [collection.id, collection]));
  const lines = lineViews(ctx, [...new Set(lineIds)].map((id) => byId.get(id)).filter(Boolean)), open = [];
  for (const line of lines) for (const item of line.entries) if (item.view.status !== 'done') open.push({ line: line.id, ...item });
  const order = new Map(byOpenness(ctx, open.map((item) => item.entry)).map((entry, at) => [entry, at]));
  return { lines, open, now: [...open].sort((a, b) => order.get(a.entry) - order.get(b.entry)) };
}
const DUST_LOCKED = 'O Pó de Pedra está trancado na Mochila.';
const dustNote = (short, dust) => `Falta Pó de Pedra para refinar (precisa de ${short}, tem ${dust}).`;
// refine = tem pó; withdraw = busca pó no stash; short = falta pó; locked = o pó está trancado.
function refineAct(ctx, item, blocks) {
  const plan = refinePlan(ctx.catalog.refine, item.view.from, item.view.target);
  if (ctx.locks.has(DUST)) return { act: 'locked', plan };
  if (count(ctx.bag, DUST) >= plan.nextDust) return { act: 'refine', plan };
  return { act: count(ctx.stash, DUST) && !blocks['dust:stash'] ? 'withdraw' : 'short', plan };
}
// Só quebra se der para chegar no pó que falta; senão, junta mais stones antes.
const canBreak = (ctx, spare, short, blocks) => spare.total > 0 && !blocks['dust:break'] && count(ctx.bag, DUST) + spare.total * BREAK_YIELD[1] >= short;
// Onde caçar o que falta em cada espaço; why = por que ele não tem hunt agora. Quem já tem o material (refine) espera só o pó.
function huntWants(ctx, world, open, blocks) {
  return open.filter((item) => item.view.status !== 'refine').map((item) => {
    const need = huntNeed(ctx, item.entry, item.view);
    if (!need) return { item, why: item.view.note || blocks['entry:' + item.entry.id] || '' };
    if (need.blocked) return { item, why: need.blocked };
    const hunts = weakestHunts(ctx, item.entry, need.hunts.filter((hunt) => !blocks['hunt:' + hunt.id] && !blocks[`source:${item.entry.id}:${hunt.id}`]));
    if (hunts.length || need.any) return { item, hunts, any: need.any };
    return { item, why: need.hunts.length ? 'As hunts que dão o que falta não abriram agora.' : NOT_HUNTED.has(itemOf(item.entry)) ? 'A linha pede material do Hazard, que não cai nas hunts que o piloto usa.' : `Não sei onde conseguir ${item.entry.kind === 'mon' ? 'este Pokémon' : (world.itemNames && world.itemNames[itemOf(item.entry)]) || 'este item'} sozinho.` };
  });
}
// Só falta pó: caça stones que ninguém pediu, para quebrar.
function stoneWant(ctx, first, spare, short, blocks) {
  const sources = {};
  for (const id of ctx.stones) if (!spare.reserved.has(id) && !ctx.locks.has(id)) for (const source of ctx.index.items[id] || []) if (!source.shiny) sources[source.species] = (sources[source.species] || 0) + source.weight;
  const hunts = huntsOf(ctx.index, Object.keys(sources).sort((a, b) => sources[b] - sources[a] || a.localeCompare(b)), ctx.options, 'any')
    .filter((hunt) => !blocks['hunt:' + hunt.id] && !blocks[`source:${first.entry.id}:${hunt.id}`]);
  return hunts.length ? { item: { ...first, view: { have: spare.total, need: Math.ceil((short - count(ctx.bag, DUST)) / BREAK_YIELD[0]) } }, hunts, stones: true } : null;
}
// Fica na hunt atual enquanto ela servir a algum espaço; senão, vai na que atende mais espaços do primeiro da lista.
function pickHunt(wanted, current) {
  const serves = (want, id) => want.any || want.hunts.some((hunt) => hunt.id === id);
  const here = wanted.filter((want) => serves(want, current));
  if (here.length) return { id: current, stay: true, wants: here };
  const score = (hunt) => wanted.filter((want) => serves(want, hunt.id)).length;
  // Empate fica com a primeira da lista, que já vem da melhor fonte para a pior.
  const hunt = wanted[0].hunts.reduce((best, candidate) => score(candidate) > score(best) ? candidate : best);
  return { id: hunt.id, hunt, stay: false, wants: wanted.filter((want) => serves(want, hunt.id)) };
}

// ---- linhas desmarcadas: entrega o que já está pronto, combina e refina as medalhas que você tem, sem caçar nem refinar outra coisa ----
const ownedUnits = (ctx, item) => count(ctx.bag, item) + count(ctx.stash, item) + Object.values(ctx.refined[item] || {}).reduce((sum, units) => sum + units, 0);
// O que as linhas marcadas ainda vão usar: os Pokémon que servem nelas e, dos itens, a quantidade que pedem. Onde há refino, que pode quebrar, fica tudo.
// raw = só as medalhas sem refino, que são as que combinam.
function heldForMarked(ctx, open) {
  const items = {}, raw = {}, mons = new Set(), hold = (item, units, map = items) => { map[item] = (map[item] || 0) + units; };
  const own = ctx.options.useDepot ? [...ctx.box, ...ctx.depot] : ctx.box, medals = new Set([...Object.keys(ctx.bag), ...Object.keys(ctx.stash), ...Object.keys(ctx.refined)].filter(parseMedal));
  for (const { entry } of open) {
    const units = targetOf(entry) > 0 ? Infinity : quantityOf(entry);
    if (units === Infinity) hold(DUST, units);
    if (entry.kind === 'mon') { for (const mon of own) if (monFits(entry.mon, mon, ctx.index, ctx.shinyTiers) && !keepReason(ctx, mon, entry.mon)) mons.add(mon.uid); continue; }
    if (entry.kind === 'item') { hold(entry.item, units); continue; }
    // As de grau menor também: juntando, viram a que a linha marcada pede.
    const want = entry.kind === 'medal' ? parseMedal(entry.medal) : entry.anyMedal;
    for (const item of want ? medals : []) {
      const medal = parseMedal(item), at = MEDAL_GRADES.indexOf(medal.grade), up = MEDAL_GRADES.indexOf(want.grade) - at;
      if (up < 0 || !(entry.kind === 'medal' ? medal.species === want.species && medal.shiny === want.shiny : anyMedalFits(ctx, want, medal))) continue;
      const chain = MEDAL_GRADES.slice(at, at + up).every((grade, step) => ctx.combine && ctx.combine.steps[grade] === MEDAL_GRADES[at + step + 1]);
      if (chain && up) hold(item, units * ctx.combine.size ** up, raw); else if (chain) hold(item, units);
    }
  }
  return { items, raw, mons };
}
// O que sobra das marcadas. view(entry) = como entregar este espaço agora mesmo; refine(entry) = como refinar uma medalha que você tem para ele;
// combine(entry) = como fazer a medalha que falta com as de grau menor, com a chance e o pó do refino que vem depois; null = não dá.
function leftovers(ctx, open) {
  const held = heldForMarked(ctx, open), pools = new Map(), loose = new Map(), anyPlans = new Map();
  // Se as sem refino vão ser combinadas, as presas e as reservadas não contam como sobra; as já refinadas só servem a quem pede refino.
  const free = (item, target) => {
    const all = held.items[item] || 0, raw = held.raw[item] || 0, refined = Object.values(ctx.refined[item] || {}).reduce((sum, units) => sum + units, 0);
    if (!raw) return ownedUnits(ctx, item) - all;
    return target > 0 && refined ? refined - all : spareMedals(ctx, item, {}).total - raw - all;
  };
  const cached = (map, target, make) => { if (!map.has(target)) map.set(target, make()); return map.get(target); };
  const pool = (target) => cached(pools, target, () => { const able = (mon) => !held.mons.has(mon.uid) && (mon.refine || 0) >= target; return { ...ctx, box: ctx.box.filter(able), depot: ctx.depot.filter(able) }; });
  const anyOf = (target) => cached(loose, target > 0, () => ({ ...ctx, locks: new Set([...ctx.locks, ...Object.keys({ ...held.items, ...held.raw }).filter((item) => free(item, target) < 1)]) }));
  const look = (entry) => {
    const item = itemOf(entry), target = targetOf(entry);
    if (item && free(item, target) < quantityOf(entry)) return null;
    return entryView(entry.kind === 'mon' ? pool(target) : item ? ctx : anyOf(target), entry);
  };
  // Na conta de combinar, o que as marcadas usam fica de fora por inteiro, além das presas e das reservadas.
  const keptMedals = {};
  for (const item of new Set([...Object.keys(held.items), ...Object.keys(held.raw)])) keptMedals[item] = (held.items[item] || 0) + (held.raw[item] || 0) + count(ctx.bag, item) + count(ctx.stash, item) - spareMedals(ctx, item, {}).total;
  // Fica guardado o pó da tentativa mais cara das marcadas, para não faltar quando o material dela chegar.
  const kept = Math.max(0, ...open.filter(({ entry, view }) => targetOf(entry) > 0 && view.status !== 'manual').map(({ entry, view }) => refinePlan(ctx.catalog.refine, view.status === 'refine' ? view.from : 0, targetOf(entry)).dust * Math.max(1, quantityOf(entry) - (view.have || 0))));
  return {
    dust: ctx.locks.has(DUST) ? 0 : Math.max(0, count(ctx.bag, DUST) + count(ctx.stash, DUST) - kept),
    view(entry) { const view = look(entry); return view && canDeliver(view) ? view : null; },
    refine(entry) {
      const target = targetOf(entry), view = isMedal(entry) && target > 0 && target <= ctx.options.refineOthers ? look(entry) : null;
      return view && ['refine', 'stash'].includes(view.status) ? { view, ...refinePlan(ctx.catalog.refine, view.from || 0, target) } : null;
    },
    combine(entry) {
      const target = targetOf(entry);
      if (!ctx.options.combineOthers || !isMedal(entry) || target > ctx.options.refineOthers || entryView(ctx, entry).status === 'waiting') return null;
      const own = look(entry), after = refinePlan(ctx.catalog.refine, 0, target);
      if ((own && !['missing', 'locked'].includes(own.status)) || after.chance < COMBINE_CHANCE) return null;
      const combine = entry.kind === 'medal' ? combinePlan(ctx, entry.medal, keptMedals) : cached(anyPlans, JSON.stringify(entry.anyMedal), () => anyCombinePlan(ctx, entry.anyMedal, keptMedals));
      return combine && { combine, ...after };
    },
  };
}
function registerStep(ctx, item) {
  const step = { type: 'register', line: item.line, entryId: item.entry.id, replace: registeredLevel(ctx, item.entry) !== null, target: item.view.target };
  if (item.entry.kind === 'mon') step.mon = item.view.mon;
  else { step.item = item.view.item; step.qty = item.view.need; if (item.entry.kind === 'anyMedal') step.chooseItem = true; }
  return step;
}
const firstByRank = (found) => found.reduce((best, next) => { const at = next.rank.findIndex((value, i) => value !== best.rank[i]); return at >= 0 && next.rank[at] < best.rank[at] ? next : best; });
// Os espaços abertos das linhas desmarcadas que make(entry) resolve; o que falhou há pouco espera.
function otherSlots(ctx, lineIds, blocks, make) {
  const marked = new Set(lineIds), found = [];
  for (const collection of ctx.catalog.collections || []) if (!marked.has(collection.id)) for (const entry of collection.entries) {
    const made = isDone(ctx, entry) || blocks['entry:' + entry.id] ? null : make(entry);
    if (made) found.push({ line: collection.id, entry, ...made, missing: collection.entries.filter((other) => !isDone(ctx, other)).length });
  }
  return found;
}
// Se o mesmo Pokémon ou item serve em vários espaços: o que pede mais refino, depois o que aceita menos coisa, depois a linha mais perto de fechar.
function otherDelivery(ctx, lineIds, rest, blocks) {
  const found = otherSlots(ctx, lineIds, blocks, (entry) => { const view = rest.view(entry); return view && { view }; });
  if (!found.length) return null;
  const item = firstByRank(found.map((slot) => ({ ...slot, rank: [-targetOf(slot.entry), slot.entry.kind === 'anyMedal' ? 1 : 0, openness(ctx, slot.entry), slot.missing] })));
  return item.view.status === 'depot' ? { type: 'fromDepot', line: item.line, entryId: item.entry.id, mon: item.view.mon } : registerStep(ctx, item);
}
// Uma medalha de cada vez, da maior chance para a menor: juntar para uma linha sem refino é certo, então vem primeiro. No empate, usa a que
// você já tem antes de juntar outras, e junta para o grau mais barato. Só começa com pó para ir até o fim, e não quebra stone para isso.
function otherMedals(ctx, lineIds, rest, blocks) {
  const inBag = count(ctx.bag, DUST), able = (plan) => plan && plan.chance > 0 && plan.dust <= rest.dust && !(plan.dust > inBag && blocks['dust:stash']) ? plan : null;
  const found = otherSlots(ctx, lineIds, blocks, (entry) => able(rest.refine(entry)) || (blocks.combine ? null : able(rest.combine(entry))));
  if (!found.length) return null;
  const { line, entry, view, combine, dust, chance } = firstByRank(found.map((slot) => ({ ...slot, rank: [-slot.chance, slot.combine ? 1 + MEDAL_GRADES.indexOf(parseMedal(slot.combine.makes).grade) : 0, slot.entry.kind === 'anyMedal' ? 1 : 0, slot.missing] }))), at = { line, entryId: entry.id };
  if (combine) return combine.withdraw ? { type: 'withdraw', ...at, item: combine.item, qty: combine.withdraw } : { type: 'combine', ...at, item: combine.item, to: combine.to, groups: combine.groups, size: combine.size };
  if (dust > inBag) return { type: 'withdraw', ...at, item: DUST, qty: dust - inBag, dust: true };
  if (view.status === 'stash') return { type: 'withdraw', ...at, item: view.item, qty: 1 };
  return { type: 'refineItem', ...at, item: view.item, from: view.from, have: view.units, target: view.target, count: 1, chance };
}
// Como as desmarcadas aparecem no painel: pronto é só o que o piloto entregaria já; held = você tem, mas uma linha marcada vai usar; wait = por que ele não faz agora.
function otherView(ctx, rest, entry, view) {
  const owned = ['ready', 'refine', 'stash', 'depot'].includes(view.status), ready = owned ? rest.view(entry) : null;
  if (ready) return ready;
  if (canDeliver(view)) return { ...view, status: 'held' };
  if (!owned && !view.combine) return view;
  const plan = rest.refine(entry), limit = ctx.options.refineOthers, target = targetOf(entry);
  if (view.combine && ctx.options.combineOthers && target <= limit) {
    const made = rest.combine(entry);
    if (made) return made.dust <= rest.dust ? { ...view, combine: made.combine } : { ...view, combine: made.combine, wait: 'espera juntar pó' };
    return { ...view, wait: refinePlan(ctx.catalog.refine, 0, target).chance < COMBINE_CHANCE ? 'chance baixa demais para gastar as medalhas, só faz em linha marcada' : 'as medalhas estão guardadas para uma linha marcada' };
  }
  if (plan) return plan.dust <= rest.dust ? plan.view : { ...plan.view, wait: 'espera juntar pó' };
  if (owned && isMedal(entry) && target <= limit) return { ...view, status: 'held' };
  return { ...view, wait: isMedal(entry) && limit && target > limit ? `passa do limite de +${limit} das desmarcadas` : 'o piloto só faz isso em linha marcada' };
}
function otherLineViews(ctx, lineIds) {
  const marked = new Set(lineIds), rest = leftovers(ctx, openSlots(ctx, lineIds).open);
  return (ctx.catalog.collections || []).filter((collection) => !marked.has(collection.id)).map((collection) => {
    const line = lineView(ctx, collection), entries = line.entries.map(({ entry, view }) => ({ entry, view: otherView(ctx, rest, entry, view) }));
    return { ...line, entries, ready: entries.some(({ view }) => canDeliver(view)) };
  });
}

// Próximo passo. blocks: { chave: motivo } com o que falhou há pouco e deve esperar.
// As desmarcadas entram quando as marcadas não têm nada para fazer na hora: já caçando, paradas ou completas. under = o que a linha marcada estaria fazendo.
function nextStep(world, state, lineIds, rawOptions, blocks = {}) {
  const ctx = prepare(world, state, rawOptions), slots = openSlots(ctx, lineIds), step = markedStep(ctx, world, state, slots, blocks);
  const idle = ['hunting', 'blocked', 'complete', 'idle'].includes(step.type);
  if (!ctx.options.deliverOthers || !(idle || step.type === 'breakStones')) return step;
  if (!blocks.others) {
    const rest = leftovers(ctx, slots.open), other = otherDelivery(ctx, lineIds, rest, blocks) || (idle ? otherMedals(ctx, lineIds, rest, blocks) : null);
    if (other) return { ...other, other: true, under: step.type, notes: step.notes };
  }
  // Nada para correr atrás, mas o que você ganhar jogando ainda pode servir em alguma linha.
  if (step.type === 'complete' || step.type === 'idle') return { type: 'watch', complete: step.type === 'complete', reason: `${step.type === 'complete' ? 'As linhas marcadas estão completas.' : 'Nenhuma linha marcada.'} Registro o que você já tiver para as outras.` };
  return step;
}
function markedStep(ctx, world, state, { lines, open, now }, blocks) {
  const notes = [];
  if (!lines.length) return { type: 'idle', reason: 'Nenhuma linha marcada.' };
  if (!open.length) return { type: 'complete', reason: 'Todas as linhas marcadas estão completas.' };
  const free = (item) => !blocks['entry:' + item.entry.id];

  for (const item of now) if (item.view.status === 'ready' && free(item)) return registerStep(ctx, item);
  for (const item of now) {
    if (!free(item)) continue;
    if (item.view.status === 'stash') return { type: 'withdraw', line: item.line, entryId: item.entry.id, item: item.view.item, qty: item.view.amount };
    if (item.view.status === 'depot') return { type: 'fromDepot', line: item.line, entryId: item.entry.id, mon: item.view.mon };
  }
  let dustShort = 0;
  for (const item of now) if (item.view.status === 'refine' && free(item)) {
    const { act, plan } = refineAct(ctx, item, blocks);
    if (act === 'locked') { notes.push(DUST_LOCKED); break; }
    if (act === 'withdraw') return { type: 'withdraw', line: item.line, entryId: item.entry.id, item: DUST, qty: count(ctx.stash, DUST), dust: true };
    if (act === 'short') { dustShort = dustShort ? Math.min(dustShort, plan.nextDust) : plan.nextDust; continue; }
    if (item.entry.kind === 'mon') return { type: 'refineMon', line: item.line, entryId: item.entry.id, mon: item.view.mon, from: item.view.from, target: item.view.target, chance: plan.chance };
    return { type: 'refineItem', line: item.line, entryId: item.entry.id, item: item.view.item, from: item.view.from, have: item.view.units, target: item.view.target, count: item.view.amount, chance: plan.chance };
  }
  const spare = dustShort ? spareStones(ctx, open.map((item) => item.entry)) : null;
  if (dustShort) {
    const first = now.find((item) => item.view.status === 'refine');
    if (canBreak(ctx, spare, dustShort, blocks)) return { type: 'breakStones', line: first.line, entryId: first.entry.id, stones: spare.stones, total: spare.total };
    notes.push(dustNote(dustShort, count(ctx.bag, DUST)));
  }

  // Falta a medalha, mas as de grau menor já dão para fazê-la.
  if (!blocks.combine) for (const item of now) if (item.view.combine && free(item)) {
    const { item: from, to, groups, size, withdraw } = item.view.combine;
    if (withdraw) return { type: 'withdraw', line: item.line, entryId: item.entry.id, item: from, qty: withdraw };
    return { type: 'combine', line: item.line, entryId: item.entry.id, item: from, to, groups, size };
  }

  if (now.some((item) => item.view.unsure)) notes.push(UNSURE);

  // Sem nada para fazer com o que já tem: escolhe a hunt que atende mais espaços, ficando na atual se ela já serve.
  const wanted = [];
  for (const want of huntWants(ctx, world, open, blocks)) if (want.hunts) wanted.push(want); else notes.push(want.why);
  if (!wanted.length && dustShort && !ctx.locks.has(DUST)) {
    const stones = stoneWant(ctx, now.find((item) => item.view.status === 'refine'), spare, dustShort, blocks);
    if (stones) wanted.push(stones);
  }
  const said = [...new Set(notes.filter(Boolean))], reason = said[0] || '';
  if (!wanted.length) return { type: 'blocked', reason: reason || 'Nada que dê para fazer agora.', notes: said };
  const pick = pickHunt(wanted, state.hunt), { item } = pick.wants[0];
  if (pick.stay) return { type: 'hunting', line: item.line, entryId: item.entry.id, hunt: state.hunt, have: item.view.have || 0, need: item.view.need || 1, reason, notes: said };
  return { type: 'hunt', line: item.line, entryId: item.entry.id, hunt: pick.id, huntName: pick.hunt.name, elite: pick.hunt.elite, reason, notes: said };
}

// A fila das linhas marcadas, na ordem em que o piloto vai seguir com o que se sabe agora: primeiro o que dá para fazer
// com o que já tem (act), depois uma hunt de cada vez (round), depois o que está parado (why) e o que já terminou.
function lineQueue(world, state, lineIds, rawOptions, blocks = {}) {
  const ctx = prepare(world, state, rawOptions), { lines, open, now } = openSlots(ctx, lineIds);
  const free = (item) => !blocks['entry:' + item.entry.id], acts = [], whys = new Map();
  const act = (order, type, item) => acts.push({ order, type, item }), why = (item, text) => { if (text && !whys.has(item.line)) whys.set(item.line, text); };
  const SIMPLE = { ready: [0, 'register'], stash: [1, 'withdraw'], depot: [1, 'fromDepot'] }, short = [];
  for (const item of now) {
    if (!free(item)) { why(item, blocks['entry:' + item.entry.id]); continue; }
    if (SIMPLE[item.view.status]) act(...SIMPLE[item.view.status], item);
    else if (item.view.status === 'refine') {
      const refine = refineAct(ctx, item, blocks);
      if (refine.act === 'refine' || refine.act === 'withdraw') act(2, 'refine', item);
      else if (refine.act === 'locked') why(item, DUST_LOCKED);
      else short.push({ item, dust: refine.plan.nextDust });
    } else if (item.view.combine && !blocks.combine) act(4, 'combine', item);
  }
  const least = Math.min(...short.map((item) => item.dust)), spare = short.length ? spareStones(ctx, open.map((item) => item.entry)) : null;
  const firstRefine = now.find((item) => item.view.status === 'refine');
  if (spare && canBreak(ctx, spare, least, blocks)) act(3, 'breakStones', firstRefine);
  for (const { item, dust } of short) why(item, dustNote(dust, count(ctx.bag, DUST)));

  let wanted = [];
  for (const want of huntWants(ctx, world, open, blocks)) if (want.hunts) wanted.push(want); else why(want.item, want.why);
  if (!wanted.length && spare) { const stones = stoneWant(ctx, firstRefine, spare, least, blocks); if (stones) wanted.push(stones); }
  const hunts = new Map(), nameOf = (id) => ((world.hunts || []).find((hunt) => hunt.id === id) || {}).name || id;
  for (let round = 0, current = state.hunt; wanted.length; round++) {
    const pick = pickHunt(wanted, current), used = new Set(pick.wants);
    for (const want of pick.wants) {
      if (!hunts.has(want.item.line)) hunts.set(want.item.line, { round, order: hunts.size, hunt: { id: pick.id, name: pick.hunt ? pick.hunt.name : nameOf(pick.id) }, stones: !!want.stones, items: [] });
      if (hunts.get(want.item.line).round === round) hunts.get(want.item.line).items.push(want.item);
    }
    wanted = wanted.filter((want) => !used.has(want)); current = pick.id;
  }
  acts.sort((a, b) => a.order - b.order);
  const rows = lines.map((line, at) => {
    const first = acts.findIndex((item) => item.item.line === line.id), hunt = hunts.get(line.id) || null, left = line.total - line.done;
    return { id: line.id, done: line.done, total: line.total, left, act: first < 0 ? null : acts[first], hunt, why: whys.get(line.id) || '',
      rank: !left ? [3, at] : first >= 0 ? [0, first] : hunt ? [1, hunt.order] : [2, at] };
  });
  return rows.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]);
}

// Bônus pela mesma conta do jogo. `pct` já vem em porcento (0.28 = 0,28%) e cresce com o refino pedido e com o grau da medalha.
const positive = (value, fallback) => Number.isFinite(value) && value > 0 ? value : fallback;
function medalFactor(refine, entry) {
  const medal = entry.kind === 'medal' ? parseMedal(entry.medal) : null;
  return medal ? positive(refine.tierMult && refine.tierMult[medal.grade], 1) * (medal.shiny ? positive(refine.shinyMult, 1) : 1) : 1;
}
const levelFactor = (refine, level) => 1 + positive(refine.levelStep, 0) * level;
function entryBonus(catalog, entry) {
  const refine = catalog.refine || {};
  return (Number(entry.bonus && entry.bonus.pct) || 0) * medalFactor(refine, entry) * levelFactor(refine, targetOf(entry));
}
// total = todos os espaços + o extra que só entra com a linha completa; cap = teto das linhas que valem por pontos.
function lineBonus(catalog, collection) {
  const refine = catalog.refine || {}, kind = collection.bonus && collection.bonus.kind, entries = collection.entries;
  const medals = entries.filter((entry) => entry.kind === 'medal').map((entry) => medalFactor(refine, entry));
  const levels = entries.filter((entry) => entry.kind !== 'item' || targetOf(entry) > 0).map(targetOf);
  const extra = (Number(collection.bonus && collection.bonus.pct) || 0) * (medals.length ? medals.reduce((sum, value) => sum + value, 0) / medals.length : 1) * levelFactor(refine, levels.length ? Math.min(...levels) : 0);
  const slots = entries.reduce((sum, entry) => sum + (entry.bonus && entry.bonus.kind === kind ? entryBonus(catalog, entry) : 0), 0);
  const cap = positive(catalog.bonusStep && catalog.bonusStep[kind], 0) ? positive(catalog.collectionCap && catalog.collectionCap[collection.id], null) : null;
  return { kind, total: slots + extra, extra, cap };
}

// ---- filtros: a mesma divisão da tela do Codex no jogo ----
const isMedal = (entry) => entry.kind === 'medal' || entry.kind === 'anyMedal';
function lineCategory(collection) {
  if (/^(loot|expedition)_/.test(collection.id)) return 'loot';
  if (collection.entries.some(isMedal)) return 'medal';
  if (collection.entries.some((entry) => entry.kind === 'mon')) return 'mon';
  return collection.entries.some((entry) => entry.kind === 'item' && targetOf(entry) > 0) ? 'relic' : 'stone';
}
// Conta tanto o bônus da linha completa quanto o de cada espaço; as resistências por tipo viram um filtro só.
function lineKinds(collection) {
  const kinds = new Set([collection.bonus, ...collection.entries.map((entry) => entry.bonus)].map((bonus) => bonus && bonus.kind).filter(Boolean));
  return [...new Set([...kinds].map((kind) => /^resist[A-Z]/.test(kind) ? 'elementResist' : kind))];
}
function lineGrades(collection) {
  const grades = new Set(collection.entries.filter(isMedal).map((entry) => entry.kind === 'medal' ? (parseMedal(entry.medal) || {}).grade : entry.anyMedal.grade).filter(Boolean));
  if (collection.id.startsWith('medal_ladder_')) grades.add('ladder');
  return [...grades];
}

module.exports = { entryBonus, lineBonus, lineCategory, lineKinds, lineGrades,
  DEFAULT_OPTIONS, DUST, GRADE_NAMES, NOT_HUNTED, UNSURE, afterSettings, buildIndex, medalName, entryView, huntNeed, isDone, itemOf, lineQueue, lineView, lineViews, otherLineViews, nextStep, normalizeOptions,
  doneLines, parseMedal, prepare, protectedReason, quantityOf, refinePlan, refusedShinies, weakestHunts, registeredLevel, settingsStep, speciesKey, targetOf, wantsShiny,
};
