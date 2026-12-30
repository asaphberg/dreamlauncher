'use strict';

// Regras dos pilotos por objetivo (Auto Tasks, Auto Bestiário e Autoboost), sem tela e sem jogo:
// recebe as tabelas do jogo e o estado da conta, e diz o próximo passo.
const { buildIndex, speciesKey } = require('./codex-logic');
const { combatCatalog } = require('./combat-catalog');
const { createMatchupIndex, effectivenessFor } = require('./pokemon-effectiveness');
const { TASK_LEVEL_BY_SPECIES, TASK_TRACKS } = require('./task-catalog');

const MODES = ['tasks', 'bestiary', 'boost'];
const GATHER_HUNTS = ['secret_place', 'the_garden'];
const PARTS_SUM = 3;        // a receita do jogo sempre soma três partes de material
const CLOSE = 0.95;         // quase empatado com o melhor: quem já está na frente fica
const STAY_BONUS = 1.5;     // a hunt atual leva vantagem, para o piloto não ficar pulando entre hunts parecidas
const ELEMENTS = Object.keys(TASK_TRACKS);

const number = (value) => Number(value || 0).toLocaleString('pt-BR');
function count(map, key) {
  const value = map && Object.prototype.hasOwnProperty.call(map, key) ? Number(map[key]) : 0;
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
function whole(value, min, max, fallback) {
  const parsed = value === '' || value == null ? NaN : Math.floor(Number(value));
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

// ---- o que a pessoa configurou ----
function normalizeConfig(value) {
  const input = value && typeof value === 'object' ? value : {}, part = (key) => input[key] && typeof input[key] === 'object' ? input[key] : {};
  const element = (raw) => ELEMENTS.includes(raw) ? raw : null, boost = part('boost');
  const name = (raw) => typeof raw === 'string' && /^[\w.' ♀♂-]{1,40}$/.test(raw) ? raw : '';
  const pair = Array.isArray(boost.pair) ? [name(boost.pair[0]), name(boost.pair[1])] : ['', ''];
  return {
    tasks: { element: element(part('tasks').element) },
    bestiary: { element: element(part('bestiary').element) },
    boost: { uid: Number.isSafeInteger(boost.uid) ? boost.uid : null, target: whole(boost.target, 1, 50, 5), element: element(boost.element),
      hunt: GATHER_HUNTS.includes(boost.hunt) ? boost.hunt : GATHER_HUNTS[0], pair: pair[0] && pair[0] === pair[1] ? [pair[0], ''] : pair, reserve: whole(boost.reserve, 0, Number.MAX_SAFE_INTEGER, 0) },
  };
}

// ---- tabelas do jogo ----
let matchups = null;
function buildWorld(raw, observed, sources) {
  if (!matchups) matchups = createMatchupIndex(combatCatalog().matchups);
  const index = buildIndex(null, raw.species, raw.hunts, observed, sources), hunts = {}, levels = {};
  for (const [name, level] of Object.entries(TASK_LEVEL_BY_SPECIES)) levels[speciesKey(name)] = level;
  for (const hunt of raw.hunts || []) hunts[hunt.id] = hunt;
  return { index, hunts, levels, matchups, tasks: raw.tasks || null, stages: raw.stages || null, boost: raw.boost || null, pairs: raw.pairs || [], itemNames: raw.itemNames || {} };
}
const titled = (id) => String(id || '').split('_').filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
const itemName = (world, id) => world.itemNames[id] || titled(id);
const speciesName = (world, key) => world.index.names[key] || titled(key);
const huntName = (world, id) => world.hunts[id] && world.hunts[id].name || titled(id);
const typesOf = (world, key) => (world.index.info[key] || {}).types || [];

// Só a hunt comum da espécie: a de elite tem outras exigências.
function huntFor(world, key) {
  const found = (world.index.bySpecies[key] || []).find((hunt) => !hunt.elite);
  if (!found) return null;
  const min = Number((world.hunts[found.id] || {}).min);
  return { id: found.id, name: found.name, key, min: Number.isFinite(min) && min > 0 ? min : world.levels[key] || 1 };
}

// ---- quem vai na frente ----
const activeOf = (state) => (state.team || []).find((mon) => mon.active) || null;
const alive = (mon) => mon.hp === undefined || Number(mon.hp) > 0;
function multiplier(world, attackType, defenseTypes) {
  const result = attackType && defenseTypes.length ? effectivenessFor(attackType, defenseTypes, world.matchups) : null;
  return result && Number.isFinite(result.multiplier) ? result.multiplier : 1;
}
// Efetividade vezes força: um super efetivo fraco demais perde para um neutro bem mais forte. Empate: quem apanha menos.
function fighterFor(world, state, hunt, blocks = {}) {
  const team = state.team || [], active = activeOf(state), target = typesOf(world, hunt.key);
  if (!team.length) return { blocked: 'Seu time está vazio.' };
  const able = team.filter((mon) => Number(mon.level) >= hunt.min);
  if (!able.length) return { blocked: `Ninguém do time tem nível ${hunt.min} para ${hunt.name}.` };
  const byAttack = able.every((mon) => Number(mon.atk) > 0);
  const rated = able.map((mon) => {
    const own = typesOf(world, speciesKey(mon.species)), mult = multiplier(world, mon.attackType || own[0], target);
    return { mon, mult, hurt: multiplier(world, target[0], own), score: mult * Number(byAttack ? mon.atk : mon.level) };
  }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score || a.hurt - b.hurt || b.mon.level - a.mon.level || a.mon.uid - b.mon.uid);
  if (!rated.length) return { blocked: `Nenhum Pokémon do time causa dano em ${speciesName(world, hunt.key)}.` };
  const ready = rated.find(({ mon }) => alive(mon) && (!blocks['switch:' + mon.uid] || (active && active.uid === mon.uid)));
  if (!ready) return { ...rated[0], down: true };
  const front = rated.find(({ mon }) => active && mon.uid === active.uid && alive(mon));
  return front && front.mult === ready.mult && front.score >= ready.score * CLOSE ? front : ready;
}

// ---- passos de caça ----
const idle = (reason) => ({ type: 'idle', reason });
const blocked = (reason) => ({ type: 'blocked', reason });
const isGather = (world, id) => !!(world.hunts[id] && world.hunts[id].gather);
function huntStep(world, state, hunt, blocks) {
  if (blocks['hunt:' + hunt.id]) return blocked(`${hunt.name}: ${blocks['hunt:' + hunt.id]}.`);
  const fighter = fighterFor(world, state, hunt, blocks);
  if (fighter.blocked) return blocked(fighter.blocked);
  const active = activeOf(state), swap = !fighter.down && active && active.uid !== fighter.mon.uid;
  const base = { hunt: hunt.id, huntName: hunt.name, fighter, mon: fighter.mon };
  if (state.hunt !== hunt.id) {
    // O jogo só deixa entrar com o da frente no nível da hunt; no Secret Place e no Garden a troca é automática, então primeiro se sai de lá.
    return swap && Number(active.level) < hunt.min && !isGather(world, state.hunt) ? { ...base, type: 'switch' } : { ...base, type: 'hunt' };
  }
  return { ...base, type: swap ? 'switch' : 'hunting' };
}
// Percorre os objetivos na ordem e fica com o primeiro que dá para caçar agora.
function firstGoal(world, state, rows, blocks, nothing) {
  const reasons = [];
  for (const row of rows) {
    const hunt = huntFor(world, row.key);
    if (!hunt) { reasons.push(`Não achei a hunt de ${row.name}.`); continue; }
    const step = huntStep(world, state, hunt, blocks);
    if (step.type === 'blocked') { reasons.push(step.reason); continue; }
    return { ...step, goal: row.id, what: row.name, have: row.have, need: row.need };
  }
  return blocked(reasons[0] || nothing);
}

// ---- Auto Tasks ----
function taskRows(world, state, element) {
  const done = (id) => Number(((state.tasks || {})[id] || {}).completed) >= 1;
  return (world.tasks || []).filter((task) => task.element === element).map((task) => {
    const key = speciesKey(task.target), finished = done(task.id);
    return { id: task.id, key, name: speciesName(world, key), need: task.goal, have: finished ? task.goal : Math.min(task.goal, Number(((state.tasks || {})[task.id] || {}).progress) || 0), done: finished, open: (task.requires || []).every(done) };
  });
}
function tasksStep(world, state, config, blocks) {
  if (!world.tasks) return idle('Não achei as tasks no jogo. Ele pode ter mudado.');
  if (!config.element) return idle('Escolha o elemento.');
  const rows = taskRows(world, state, config.element);
  if (!rows.length) return idle('Não há tasks deste elemento.');
  if (rows.every((row) => row.done)) return { type: 'complete', reason: `Todas as tasks de ${TASK_TRACKS[config.element].label} estão completas.` };
  return firstGoal(world, state, rows.filter((row) => !row.done && row.open), blocks, 'As tasks que faltam ainda estão travadas no jogo.');
}

// ---- Auto Bestiário: o elemento vale para qualquer um dos tipos da espécie, na ordem da Pokédex ----
function bestiaryRows(world, state, element) {
  const kills = {};
  for (const [name, entry] of Object.entries(state.bestiary || {})) kills[speciesKey(name)] = Math.max(kills[speciesKey(name)] || 0, Number(entry && entry.kills) || 0);
  const rows = [];
  for (const [name, stages] of Object.entries(world.stages || {})) {
    const key = speciesKey(name), info = world.index.info[key];
    if (!info || !stages.length || !(info.types || []).includes(element) || !huntFor(world, key) || rows.some((row) => row.key === key)) continue;
    const total = kills[key] || 0, need = stages[stages.length - 1];
    rows.push({ id: key, key, num: Number(info.num) || 9999, name: speciesName(world, key), have: Math.min(total, need), need, stage: stages.filter((value) => total >= value).length, stages: stages.length, done: total >= need });
  }
  return rows.sort((a, b) => a.num - b.num);
}
function bestiaryStep(world, state, config, blocks) {
  if (!world.stages) return idle('Não achei o Bestiário no jogo. Ele pode ter mudado.');
  if (!config.element) return idle('Escolha o elemento.');
  const rows = bestiaryRows(world, state, config.element);
  if (!rows.length) return idle('Não há espécies deste elemento para caçar.');
  if (rows.every((row) => row.done)) return { type: 'complete', reason: `O Bestiário de ${TASK_TRACKS[config.element].label} está completo.` };
  return firstGoal(world, state, rows.filter((row) => !row.done), blocks, 'Nada que dê para caçar agora.');
}

// ---- Autoboost: sempre a pedra garantida ----
const share = (base, pct) => Math.max(1, Math.round(base * pct / 100));   // a mesma conta do jogo
const stockOf = (state, item) => Math.max(0, count(state.bag, item) + count(state.stash, item) - count(state.bagReserved, item));
const tierAt = (world, boost) => world.boost.tiers.filter((tier) => tier.from <= boost).pop();
const stoneId = (element, tier, cls) => `boost_stone_${element}_${tier.key}_${cls}_sure`;
function classOf(world, mon) { const pair = world.boost.classes[world.index.names[speciesKey(mon.species)]]; return pair ? pair[mon.shiny ? 1 : 0] : null; }
function boostElements(world, mon) { return typesOf(world, speciesKey(mon.species)).filter((type) => world.boost && world.boost.elements[type]); }
function combos(list, size) {
  if (size === 0) return [[]];
  return list.flatMap((item, at) => combos(list.slice(at + 1), size - 1).map((rest) => [item, ...rest]));
}

// Melhor hunt para um item: chance de cair vezes a vantagem do time ali. Só fontes comuns, nunca as que dependem de shiny.
function itemStep(world, state, item, blocks) {
  let best = null; const reasons = [];
  for (const source of world.index.items[item] || []) {
    const hunt = source.shiny ? null : huntFor(world, source.species);
    if (!hunt) continue;
    if (blocks[`source:${item}:${hunt.id}`]) { reasons.push(`${hunt.name}: não caiu ${itemName(world, item)}.`); continue; }
    const step = huntStep(world, state, hunt, blocks);
    if (step.type === 'blocked') { reasons.push(step.reason); continue; }
    const loot = ((world.index.info[source.species] || {}).dexLoot || []).find((drop) => String(drop.item || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_') === item);
    const score = (Number(loot && loot.chance) || 0.01) * step.fighter.mult * (state.hunt === hunt.id ? STAY_BONUS : 1);
    if (!best || score > best.score) best = { score, step };
  }
  return best || { score: 0, step: blocked(reasons[0] || `Não sei onde cai ${itemName(world, item)}.`) };
}
// As partes que faltam menos; entre iguais, as que caem na hunt mais fácil para o time.
function pickParts(world, state, element, tier, pct, blocks) {
  const parts = world.boost.elements[element].parts.map((part) => {
    const need = share(tier.sure.item * part.mult, pct), have = stockOf(state, part.item), hunt = itemStep(world, state, part.item, blocks);
    return { item: part.item, mult: part.mult, need, have, hunt, cost: (Math.max(0, need - have) / share(tier.sure.item, pct)) + (have < need && hunt.step.type === 'blocked' ? 100 : 0) };
  });
  const size = element === 'ghost' || element === 'dark' ? 2 : 3, sum = (list, key) => list.reduce((total, part) => total + part[key], 0);
  const valid = combos(parts, size).filter((list) => sum(list, 'mult') === PARTS_SUM).map((list) => ({ list, cost: sum(list, 'cost'), score: list.reduce((total, part) => total + part.hunt.score, 0) }));
  valid.sort((a, b) => a.cost - b.cost || b.score - a.score);
  return valid.length ? valid[0].list : null;
}
function gatherProblem(world, state, config) {
  const hunt = world.hunts[config.hunt];
  if (!hunt || !hunt.gather) return 'Não achei a hunt de fragmentos no jogo.';
  const known = (name) => name && world.pairs.some((entry) => entry.species === name);
  if (!known(config.pair[0]) || !known(config.pair[1]) || config.pair[0] === config.pair[1]) return `Escolha a dupla de Pokémon para ${hunt.name}.`;
  const { entry, size, trainer } = hunt.gather, team = state.team || [];
  if (Number.isFinite(state.trainerLevel) && state.trainerLevel < trainer) return `${hunt.name} pede treinador nível ${trainer}.`;
  if (team.length < size || team.some((mon) => Number(mon.level) < entry)) return `${hunt.name} pede ${size} Pokémon no time, todos do nível ${entry} para cima.`;
  return null;
}
const samePair = (a, b) => !!a && !!b && a.length === 2 && b.length === 2 && (speciesKey(a[0]) === speciesKey(b[0]) && speciesKey(a[1]) === speciesKey(b[1]) || speciesKey(a[0]) === speciesKey(b[1]) && speciesKey(a[1]) === speciesKey(b[0]));
function gatherStep(world, state, config, blocks) {
  const problem = gatherProblem(world, state, config), name = huntName(world, config.hunt);
  if (problem) return blocked(problem);
  if (blocks['hunt:' + config.hunt]) return blocked(`${name}: ${blocks['hunt:' + config.hunt]}.`);
  return { type: state.hunt === config.hunt && samePair(state.route, config.pair) ? 'hunting' : 'gather', hunt: config.hunt, huntName: name, pair: config.pair };
}

function boostPlan(world, state, config, blocks = {}) {
  if (!world.boost) return { problem: 'Não achei as regras do Boost no jogo. Ele pode ter mudado.' };
  if (config.uid == null) return { problem: 'Escolha o Pokémon.' };
  const mon = (state.box || []).find((item) => item.uid === config.uid);
  if (!mon) return { problem: (state.depot || []).some((item) => item.uid === config.uid) ? 'Este Pokémon está no Depósito. Tire-o de lá primeiro.' : 'Este Pokémon não está mais na sua box.' };
  if (mon.guildLoanId != null) return { problem: 'Pokémon emprestado da guilda não pode receber Boost.' };
  const elements = boostElements(world, mon), cls = classOf(world, mon), pct = world.boost.classPct[cls];
  if (!elements.length || !pct) return { problem: 'Não achei a receita de Boost deste Pokémon.' };
  const element = elements.includes(config.element) ? config.element : elements[0], boost = Number(mon.boost) || 0, target = Math.min(config.target, world.boost.max);
  const plan = { mon, element, elements, cls, boost, target, done: boost >= target, needs: [], total: null };
  if (plan.done) return plan;
  const tier = tierAt(world, boost), recipe = world.boost.elements[element], parts = pickParts(world, state, element, tier, pct, blocks);
  if (!parts) return { problem: 'Não achei a receita de Boost deste Pokémon.' };
  const row = (kind, item, need) => ({ kind, item, name: itemName(world, item), need, have: stockOf(state, item) });
  plan.stone = stoneId(element, tier, cls);
  plan.inBag = count(state.bag, plan.stone); plan.inStash = count(state.stash, plan.stone);
  plan.parts = parts.map((part) => part.item);
  // Fragmento primeiro: é o que mais demora, e a dupla de lá pode ir largando o resto.
  plan.needs = [row('fragment', recipe.fragment, share(tier.sure.fragment, pct)), ...parts.map((part) => ({ ...row('part', part.item, part.need), step: part.hunt.step })), row('stone', recipe.stone, share(tier.sure.stone, pct))];
  plan.gold = { need: share(tier.sureGoldCost, pct), have: Math.max(0, (Number(state.money) || 0) - config.reserve) };
  plan.total = { levels: target - boost, fragment: 0, stone: 0, part: 0, gold: 0 };
  for (let level = boost; level < target; level++) {
    const at = tierAt(world, level);
    plan.total.fragment += share(at.sure.fragment, pct); plan.total.stone += share(at.sure.stone, pct);
    plan.total.part += parts.reduce((sum, part) => sum + share(at.sure.item * part.mult, pct), 0); plan.total.gold += share(at.sureGoldCost, pct);
  }
  return plan;
}
function boostStep(world, state, config, blocks) {
  const plan = boostPlan(world, state, config, blocks);
  if (plan.problem) return idle(plan.problem);
  if (plan.done) return { type: 'complete', reason: `${plan.mon.species} está em +${plan.boost}.` };
  const notes = [], base = { mon: plan.mon, stone: plan.stone };
  if (plan.inBag + plan.inStash > 0 && !blocks.apply) {
    return plan.inBag ? { ...base, type: 'apply', from: plan.boost } : { type: 'withdraw', item: plan.stone, qty: 1 };
  }
  if (blocks.apply) notes.push(`O jogo não aceitou a pedra (${blocks.apply}).`);
  const lacking = plan.needs.filter((need) => need.have < need.need), broke = plan.gold.have < plan.gold.need;
  if (!lacking.length && !broke && plan.inBag + plan.inStash === 0) {
    if (!blocks.craft) return { ...base, type: 'craft', materials: plan.parts, gold: plan.gold.need };
    notes.push(`O jogo não aceitou fabricar a pedra (${blocks.craft}).`);
  }
  if (!lacking.length && !broke) return blocked(notes[0] || 'Esperando o jogo aceitar a pedra.');
  const goals = lacking.map((need) => ({ ...need, step: need.kind === 'fragment' ? gatherStep(world, state, config, blocks) : need.step || itemStep(world, state, need.item, blocks).step }));
  // Ouro vem de qualquer caça: a da pedra do elemento já adianta o próximo nível.
  if (!goals.length) goals.push({ kind: 'gold', name: 'ouro', need: plan.gold.need, have: plan.gold.have, step: itemStep(world, state, plan.needs[plan.needs.length - 1].item, blocks).step });
  for (const goal of goals) {
    if (goal.step.type === 'blocked') { notes.push(goal.step.reason); continue; }
    return { ...goal.step, goal: goal.item || goal.kind, kind: goal.kind, what: goal.name, have: goal.have, need: goal.need, skipped: notes };
  }
  return blocked(notes[0] || 'Nada que dê para fazer agora.');
}

const STEPS = { tasks: tasksStep, bestiary: bestiaryStep, boost: boostStep };
function goalStep(world, state, mode, config, blocks = {}) { return STEPS[mode](world, state, config[mode], blocks); }

// ---- ajustes do jogo ----
// Itens que a venda automática não pode levar enquanto o Autoboost junta material.
function protectedItems(world, state, mode, config) {
  const plan = mode === 'boost' ? boostPlan(world, state, config.boost) : null;
  if (!plan || plan.problem || plan.done) return new Set();
  const recipe = world.boost.elements[plan.element];
  return new Set([...recipe.parts.map((part) => part.item), recipe.fragment, recipe.stone, ...world.boost.tiers.map((tier) => stoneId(plan.element, tier, plan.cls))]);
}
// kept guarda o que era do jogador. want null = piloto parado: tudo volta a ser como era.
function settingStep(state, want, kept, blocks = {}) {
  const items = want ? want.items : new Set(), selling = state.autoSell && state.autoSell.items || [], removed = kept.items || [];
  if (!blocks['setting:items']) {
    const off = selling.filter((item) => items.has(item)), on = removed.filter((item) => !items.has(item) && !selling.includes(item));
    if (off.length) return { type: 'setting', key: 'items', items: off, on: false, restore: false, kept: { ...kept, items: [...new Set([...removed, ...off])] } };
    if (on.length) return { type: 'setting', key: 'items', items: on, on: true, restore: true, kept: { ...kept, items: removed.filter((item) => !on.includes(item)) } };
  }
  if (!blocks['setting:rotation']) {
    // Se a rotação não está como o piloto deixou, foi o jogador que mudou: passa a ser o novo original.
    const old = kept.rotation, original = old && old.applied === state.rotation ? old.original : state.rotation, value = !!original && !want;
    if (value !== state.rotation) {
      const next = { ...kept };
      if (value === original) delete next.rotation; else next.rotation = { original, applied: value };
      return { type: 'setting', key: 'rotation', value, restore: value === original, kept: next };
    }
  }
  return null;
}

module.exports = { ELEMENTS, GATHER_HUNTS, MODES, activeOf, bestiaryRows, boostElements, boostPlan, buildWorld, fighterFor, goalStep, huntFor, huntName, isGather, itemName, normalizeConfig, number, protectedItems, samePair, settingStep, speciesName, stockOf, taskRows };
