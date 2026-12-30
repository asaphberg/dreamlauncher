'use strict';

// Liga um piloto por objetivo a cada tela do jogo, guarda o que cada personagem configurou e monta o que o painel mostra.
const { runInPage } = require('./codex-bridge');
const { createGoalPilot, MODE_NAMES } = require('./goals-pilot');
const { ELEMENTS, GATHER_HUNTS, MODES, bestiaryRows, boostElements, boostPlan, fighterFor, huntFor, huntName, itemName, normalizeConfig, speciesName, taskRows } = require('./goals-logic');
const { TASK_TRACKS } = require('./task-catalog');

const ITEM_SOURCES = require('./assets/codex-sources.json');

const TICK_MS = 4000;
const SAVE_VERSION = 1;
const elementName = (id) => TASK_TRACKS[id] ? TASK_TRACKS[id].label : id;

function createGoalsService({ games, isGameUrl, load, save, observed, push, pushRunning = () => {}, lock = null, now = Date.now }) {
  const saved = load() || {};
  let openSlot = null, timer = null, announced = '';

  function profile(characterId) {
    const value = characterId && Object.prototype.hasOwnProperty.call(saved, characterId) ? saved[characterId] : null;
    return { config: normalizeConfig(value && value.config), kept: value && value.kept && typeof value.kept === 'object' ? value.kept : {} };
  }
  function store(pilot) {
    if (!pilot.characterId) return;
    Object.defineProperty(saved, pilot.characterId, { value: { version: SAVE_VERSION, config: pilot.config, kept: pilot.kept }, enumerable: true, configurable: true, writable: true });
    save(saved);
  }
  const gameOf = (slot) => games.find((item) => item.slot === slot);
  function pilotOf(slot) {
    const game = gameOf(slot);
    if (!game) return null;
    if (!game._goals) {
      const pilot = createGoalPilot({ bridge: (command) => runInPage(game, command, isGameUrl), observed, sources: ITEM_SOURCES, now, onChange: () => publish(slot), onKept: () => { store(game._goals); wake(); },
        mayAct: () => lock ? lock.waiting('goals', slot, pilot.characterId) : '',
        onCharacter: (characterId) => { const own = profile(characterId); pilot.config = own.config; pilot.kept = own.kept; } });
      game._goals = pilot;
    }
    return game._goals;
  }

  // ---- o que o painel mostra ----
  function listState(rows, pilot, mode) {
    const current = pilot.running && pilot.mode === mode && pilot.step && pilot.step.goal;
    return rows.map((row) => {
      const hunt = row.done ? null : huntFor(pilot.world, row.key), best = hunt && fighterFor(pilot.world, pilot.state, hunt);
      return { id: row.id, name: row.name, have: row.have, need: row.need, stage: row.stage, stages: row.stages,
        state: row.done ? 'done' : row.id === current ? 'now' : row.open === false ? 'locked' : best && best.blocked || !hunt ? 'stuck' : 'next',
        note: row.done ? '' : !hunt ? 'Não achei a hunt.' : best.blocked || `${best.mon.species} (×${best.mult.toLocaleString('pt-BR')}) · nível ${hunt.min}` };
    });
  }
  function boostView(pilot) {
    const { world, state } = pilot, config = pilot.config.boost, team = new Set(state.team.map((mon) => mon.uid));
    const mons = state.box.filter((mon) => mon.guildLoanId == null).map((mon) => ({ uid: mon.uid, name: `${mon.shiny ? 'Shiny ' : ''}${mon.species}`, level: mon.level, boost: mon.boost || 0, team: team.has(mon.uid) || mon.inParty, elements: boostElements(world, mon) }))
      .filter((mon) => mon.elements.length).sort((a, b) => b.team - a.team || b.boost - a.boost || b.level - a.level || a.name.localeCompare(b.name));
    const plan = boostPlan(world, state, config);
    const view = { mons, hunts: GATHER_HUNTS.map((id) => ({ id, name: huntName(world, id), entry: world.hunts[id] && world.hunts[id].gather && world.hunts[id].gather.entry, chance: world.hunts[id] && world.hunts[id].gather && world.hunts[id].gather.chance })),
      pairs: world.pairs.map(({ species, types }) => ({ id: species, name: speciesName(world, species.toLowerCase().replace(/[^a-z0-9]/g, '')), types: (types || []).map(elementName).join(' / ') })), problem: plan.problem || '', done: !!plan.done, needs: [], total: null, elements: (plan.elements || []).map((id) => ({ id, name: elementName(id) })), element: plan.element || null, boost: plan.boost, target: plan.target };
    if (plan.problem || plan.done) return view;
    const current = pilot.running && pilot.mode === 'boost' && pilot.step && pilot.step.goal;
    view.needs = [...plan.needs.map(({ item, name, need, have }) => ({ id: item, name, need, have: Math.min(have, need), done: have >= need, now: item === current })),
      { id: 'gold', name: 'Ouro', need: plan.gold.need, have: Math.min(plan.gold.have, plan.gold.need), done: plan.gold.have >= plan.gold.need, now: current === 'gold' }];
    view.stones = plan.inBag + plan.inStash; view.total = plan.total;
    view.fragment = itemName(world, plan.needs[0].item); view.stoneName = plan.needs[plan.needs.length - 1].name;
    return view;
  }
  function payload(slot) {
    const accounts = games.map((game) => ({ slot: game.slot, name: game.charName || `Tela ${game.slot}`, running: !!(game._goals && game._goals.running), mode: game._goals && game._goals.running ? game._goals.mode : null }));
    const pilot = slot == null ? null : pilotOf(slot);
    if (!pilot) return { slot: null, accounts, ready: false };
    const base = { slot, accounts, characterId: pilot.characterId, ready: !!(pilot.world && pilot.state), running: pilot.running, mode: pilot.mode, status: pilot.status, detail: pilot.detail, config: pilot.config, problems: Object.fromEntries(MODES.map((mode) => [mode, pilot.problem(mode)])), totals: pilot.totals, log: pilot.log, changed: Object.keys(pilot.kept).length > 0, skipped: pilot.running && pilot.step && pilot.step.skipped || [] };
    if (!base.ready) return base;
    const { world, state, config } = pilot, tally = (rows) => ({ done: rows.filter((row) => row.done).length, total: rows.length });
    base.elements = ELEMENTS.map((id) => ({ id, name: elementName(id), icon: TASK_TRACKS[id].icon, tasks: tally(taskRows(world, state, id)), bestiary: tally(bestiaryRows(world, state, id)) }));
    base.tasks = config.tasks.element ? listState(taskRows(world, state, config.tasks.element), pilot, 'tasks') : [];
    base.bestiary = config.bestiary.element ? listState(bestiaryRows(world, state, config.bestiary.element), pilot, 'bestiary') : [];
    base.boost = boostView(pilot);
    return base;
  }

  // Avisa o botão da barra quando algum piloto liga ou desliga, mesmo com o painel fechado.
  function announce(slot) {
    const slots = games.filter((game) => game._goals && game._goals.running).map((game) => game.slot), key = slots.join(',');
    if (key === announced) return;
    const pilot = slot != null && announced.split(',').includes(String(slot)) && !slots.includes(slot) ? pilotOf(slot) : null;
    announced = key;
    pushRunning({ slots, stopped: pilot ? pilot.detail : '', name: pilot ? pilot.label() : '' });
  }
  function publish(slot) { announce(slot); if (openSlot === slot) push(payload(slot)); }

  // Ajustes ainda por devolver, inclusive os de quando o launcher foi fechado com o piloto ligado: o personagem pode entrar em qualquer tela.
  const owesOne = (value) => !!(value && value.kept && Object.keys(value.kept).length);
  const active = (game) => game.slot === openSlot || (game._goals && !game._goals.idle()) || Object.values(saved).some(owesOne);
  async function tick() {
    await Promise.all(games.filter(active).map(async (game) => { await pilotOf(game.slot).tick(); publish(game.slot); }));
  }
  function wake() {
    const needed = openSlot != null || games.some(active);
    if (needed && !timer) timer = setInterval(() => { wake(); tick().catch(() => {}); }, TICK_MS);
    if (!needed && timer) { clearInterval(timer); timer = null; }
    announce(null);
  }
  function stop(slot, reason) { const pilot = pilotOf(slot); if (pilot) pilot.stop(reason, 'info'); wake(); }

  if (lock) lock.join({
    name: 'goals',
    label: (slot) => { const game = gameOf(slot); return game && game._goals && game._goals.mode ? game._goals.label() : 'piloto de Tasks, Bestiário e Boost'; },
    running: (slot) => { const game = gameOf(slot); return !!(game && game._goals && game._goals.running); },
    idle: (slot, characterId) => { const game = gameOf(slot); return !(game && game._goals && !game._goals.idle()) && !owesOne(saved[characterId]); },
    stop,
  });

  wake();
  return {
    wake,
    async open(slot) {
      openSlot = gameOf(slot) ? slot : games.length ? games[0].slot : null; wake();
      if (openSlot != null) await pilotOf(openSlot).tick();
      return payload(openSlot);
    },
    close() { openSlot = null; wake(); },
    setConfig(slot, mode, value) {
      const pilot = pilotOf(slot);
      if (pilot && pilot.characterId && MODES.includes(mode) && value && typeof value === 'object') { pilot.reconfigure(normalizeConfig({ ...pilot.config, [mode]: { ...pilot.config[mode], ...value } })); store(pilot); }
      return payload(slot);
    },
    setRunning(slot, mode, on) {
      const pilot = pilotOf(slot);
      // Sem o que fazer, nem liga: não derruba à toa o piloto que está trabalhando.
      if (pilot && on === true && MODES.includes(mode) && !pilot.problem(mode)) { if (lock) lock.take('goals', slot, MODE_NAMES[mode]); pilot.start(mode); }
      else if (pilot && on !== true) pilot.stop('Você desligou o piloto.', 'info');
      wake();
      return payload(slot);
    },
    payload, tick,
    dispose() { if (timer) clearInterval(timer); timer = null; },
  };
}

module.exports = { createGoalsService };
