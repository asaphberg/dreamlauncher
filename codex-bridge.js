'use strict';

// Ponte com a página do jogo. A função abaixo roda dentro da página e só usa as funções que o próprio
// jogo já expõe para as próprias telas (Codex, Loja, Boost, hunts), então cada pedido passa pelas mesmas validações de quando se clica.
async function codexBridge(command, load, page) {
  const KEY = '__dreamlauncherCodex';
  const scope = page || window;
  const doc = scope.document;

  // Só arquivos que o próprio jogo já carregou.
  function gameFiles() {
    return [...new Set([...doc.querySelectorAll('script[type="module"][src]'), ...doc.querySelectorAll('link[rel="modulepreload"][href]')]
      .map((node) => new URL(node.src || node.href, scope.location.href))
      .filter((url) => url.origin === scope.location.origin && /^\/assets\/[\w-]+\.js$/.test(url.pathname)).map((url) => url.href))];
  }
  async function connect() {
    if (scope[KEY]) return scope[KEY];
    const found = {};
    const complete = () => found.store && found.character && found.catalog && found.species && found.texts && found.shiny && found.items && found.options;
    for (const url of gameFiles()) {
      if (complete()) break;
      let module;
      try { module = await load(url); } catch { continue; }
      // As opções que o servidor manda são lidas por consultas de uma linha sobre a mesma variável. Só vale um grupo grande delas, para não chamar função desconhecida.
      const getters = {};
      for (const name of Object.keys(module)) {
        const value = module[name], shape = typeof value === 'function' && value.length === 0 && /^function [\w$]+\(\)\s*\{\s*return [\w$]+\(([\w$]+)\);?\s*\}$/.exec(Function.prototype.toString.call(value));
        if (shape) (getters[shape[1]] || (getters[shape[1]] = [])).push(value);
      }
      for (const list of Object.values(getters)) if (!found.options && list.length >= 10) found.options = list;
      for (const name of Object.keys(module)) {
        const value = module[name];
        if (typeof value === 'function' && typeof value.getState === 'function') {
          const state = value.getState();
          if (state && typeof state.registerCodex === 'function' && typeof state.setHunt === 'function') found.store = value;
          else if (state && 'selectedCharacterId' in state) found.character = found.character || value;
        } else if (value && typeof value === 'object') {
          if (!found.catalog && Array.isArray(value.collections) && value.refine && Array.isArray(value.refine.chances)) found.catalog = value;
          else if (!found.species && value.Bulbasaur && Array.isArray(value.Bulbasaur.types)) found.species = value;
          else if (!found.items && value.fire_stone && value.fire_stone.kind === 'stone') found.items = value;
          else if (!found.texts && typeof value['codex.collection.base.name'] === 'string') found.texts = value;
        } else if (typeof value === 'function' && !found.shiny && value.length === 1 && /^function[^{]*\{\s*return[^;]*\.shinyTiers\b/.test(Function.prototype.toString.call(value))) {
          // Só consulta uma tabela (espécie -> tier do shiny); reconhecida pelo texto, sem chamar função desconhecida.
          if (/^(T\d+|UR)$/.test(value('Bulbasaur'))) found.shiny = value;
        }
      }
    }
    if (!found.store || !found.catalog || !found.species) return null;   // jogo ainda carregando, ou mudou de formato
    scope[KEY] = found;
    return found;
  }

  // O que só os pilotos de Tasks, Bestiário e Boost usam. Funções são reconhecidas pelo texto e só fazem contas sobre tabelas do jogo.
  const GOAL_PARTS = {
    level: [1, /return\s+[\w$]+\s*!==\s*(?:void 0|undefined)\s*\?\s*\{\s*min:\s*[\w$]+,\s*max:\s*[\w$]+\s*\}\s*:\s*[\w$]+\([\w$]+\.species\s*\?\?\s*[\w$]+\.pool\)/],
    gather: [1, /routeMode\s*===\s*["']gather["']\s*\?\s*[\w$]+\([\w$]+\.routeProfile\)\s*:\s*(?:void 0|undefined)/],
    boostClass: [3, /["']Mitico["']\s*\?\s*["']splus["'][\s\S]*\?\.tier\s*===\s*1\s*\?\s*["']t1["']/],
    attack: [1, /\?\?\s*[\w$]+\[[\w$]+\.species\]\?\.types\[0\]/],
    stage: [2, /\.bestiaryTiers\[/],
  };
  async function connectGoals(game) {
    if (game.goals) return game.goals;
    const goals = {};
    const complete = () => goals.tasks && goals.boost && goals.shinyTiers && Object.keys(GOAL_PARTS).every((key) => goals[key]);
    for (const url of gameFiles()) {
      if (complete()) break;
      let module;
      try { module = await load(url); } catch { continue; }
      for (const name of Object.keys(module)) {
        const value = module[name];
        if (typeof value === 'function') {
          if (typeof value.getState === 'function') continue;
          const text = Function.prototype.toString.call(value);
          if (text.length > 600) continue;
          for (const [key, [size, shape]] of Object.entries(GOAL_PARTS)) if (!goals[key] && value.length === size && shape.test(text)) goals[key] = value;
        } else if (Array.isArray(value)) {
          if (!goals.tasks && value.length && value[0] && Array.isArray(value[0].requires) && value[0].goal > 0 && typeof value[0].target === 'string' && value[0].element) goals.tasks = value;
        } else if (value && typeof value === 'object') {
          if (!goals.boost && value.classPct && Array.isArray(value.tiers) && value.elements && value.max > 0) goals.boost = value;
          else if (!goals.shinyTiers && /^(T\d+|UR)$/.test(value.Bulbasaur) && Object.keys(value).length > 100) goals.shinyTiers = value;
        }
      }
    }
    game.goals = goals;
    return goals;
  }

  const game = await connect();
  if (!game) return { ok: false, reason: 'loading' };
  const state = game.store.getState();
  const characterId = game.character ? game.character.getState().selectedCharacterId : null;

  if (command.type === 'describe') {
    // Sem personagem dentro do jogo a lista de hunts ainda não chegou.
    if (state.screen !== 'game' || !Array.isArray(state.hunts) || !state.hunts.length) return { ok: false, reason: 'offline' };
    const species = {}, names = {}, bonusNames = {}, shinyTiers = {};
    if (game.shiny) for (const name of Object.keys(game.species)) shinyTiers[name] = game.shiny(name);
    for (const [name, data] of Object.entries(game.species)) species[name] = { types: data.types, tier: data.tier, dexLoot: data.dexLoot };
    for (const collection of game.catalog.collections) {
      const text = game.texts && game.texts[`codex.collection.${collection.id}.name`];
      if (typeof text === 'string') names[collection.id] = text;
    }
    const itemNames = {}, stones = Object.keys(game.items || {}).filter((id) => game.items[id].kind === 'stone');
    for (const id of new Set([...stones, ...game.catalog.collections.flatMap((collection) => collection.entries.map((entry) => entry.item).filter(Boolean))])) {
      const text = game.texts && game.texts[`item.name.${id}`] || game.items && game.items[id] && game.items[id].name;
      if (typeof text === 'string') itemNames[id] = text;
    }
    for (const key of Object.keys(game.texts || {})) if (key.startsWith('codex.bonus_kind.')) bonusNames[key.slice('codex.bonus_kind.'.length)] = game.texts[key];
    return { ok: true, catalog: { collections: game.catalog.collections, refine: game.catalog.refine, bonusStep: game.catalog.bonusStep, collectionCap: game.catalog.collectionCap },
      species, names, bonusNames, itemNames, stones, shinyTiers: game.shiny ? shinyTiers : null,
      hunts: state.hunts.map(({ id, name, species: list, tier, type, eliteMinLevel }) => ({ id, name, species: list, tier, type, eliteMinLevel })) };
  }

  // As tabelas dos pilotos de Tasks, Bestiário e Boost. O que não for reconhecido volta null, e só o piloto que depende dele fica parado.
  if (command.type === 'describeGoals') {
    if (state.screen !== 'game' || !Array.isArray(state.hunts) || !state.hunts.length) return { ok: false, reason: 'offline' };
    const goals = await connectGoals(game), tryFor = (call) => { try { return call(); } catch { return undefined; } };
    const keyOf = (name) => String(name || '').replace(/♀/g, 'f').replace(/♂/g, 'm').toLowerCase().replace(/[^a-z0-9]/g, '');
    const species = {}, dexName = {}, itemNames = {}, elite = new Set();
    for (const [name, data] of Object.entries(game.species)) { species[name] = { num: data.num, types: data.types, tier: data.tier, dexLoot: data.dexLoot }; dexName[keyOf(name)] = name; }
    const hunts = state.hunts.map((hunt) => {
      const place = goals.gather && tryFor(() => goals.gather(hunt)), range = goals.level && hunt.type !== 'city' && tryFor(() => goals.level(hunt));
      if (hunt.eliteMinLevel > 0) for (const name of hunt.species || hunt.pool || []) if (dexName[keyOf(name)]) elite.add(dexName[keyOf(name)]);
      return { id: hunt.id, name: hunt.name, species: hunt.species, tier: hunt.tier, type: hunt.type, eliteMinLevel: hunt.eliteMinLevel, min: range && range.min,
        gather: place && place.entryLevel > 0 ? { entry: place.entryLevel, size: 6, trainer: 80, chance: place.fragmentChance } : undefined };
    });
    // Os degraus do Bestiário saem da própria conta do jogo: procura o menor número de abates que já conta cada um.
    let stages = null;
    if (goals.stage) {
      stages = {};
      for (const name of Object.keys(species)) {
        const total = tryFor(() => goals.stage(name, 1e9)), list = [];
        for (let stage = 1; stage <= total && stage <= 10; stage++) {
          let low = 1, high = 1e9;
          while (low < high) { const middle = Math.floor((low + high) / 2); if (goals.stage(name, middle) >= stage) high = middle; else low = middle + 1; }
          list.push(low);
        }
        if (list.length) stages[name] = list;
      }
    }
    let boost = null;
    if (goals.boost && goals.boostClass && goals.shinyTiers) {
      const tables = { dex: game.species, shinyTiers: goals.shinyTiers }, classes = {};
      for (const name of Object.keys(species)) { const pair = [false, true].map((shiny) => tryFor(() => goals.boostClass(name, shiny, tables))); if (pair.every((value) => goals.boost.classPct[value] > 0)) classes[name] = pair; }
      boost = { max: goals.boost.max, classPct: goals.boost.classPct, elements: goals.boost.elements, classes, tiers: goals.boost.tiers.map(({ key, from, sureGoldCost, sure }) => ({ key, from, sureGoldCost, sure })) };
      for (const recipe of Object.values(boost.elements)) for (const id of [recipe.fragment, recipe.stone, ...recipe.parts.map((part) => part.item)]) {
        const text = game.texts && game.texts[`item.name.${id}`] || game.items && game.items[id] && game.items[id].name;
        if (typeof text === 'string') itemNames[id] = text;
      }
    }
    const tasks = goals.tasks ? goals.tasks.filter((task) => state.gen2Enabled !== false || task.generation === 1).map(({ id, element, target, goal, requires }) => ({ id, element, target, goal, requires })) : null;
    return { ok: true, species, hunts, tasks, stages, boost, itemNames, pairs: [...elite].sort().map((name) => ({ species: name, types: species[name].types })) };
  }

  // Combinar medalhas: só os graus em que o jogo garante 100% de chance e não cobra ouro. null = não combina.
  function combineRule() {
    const read = (getter) => { try { const value = getter(); return value && typeof value === 'object' && Array.isArray(value.medalSteps) ? value : null; } catch { return null; } };
    if (!game.combine) game.combine = (game.options || []).find(read);
    const rule = game.combine && read(game.combine);
    if (!rule || rule.enabled !== true || !Number.isSafeInteger(rule.size) || rule.size < 2 || typeof state.combineMedalsBatch !== 'function') return null;
    const steps = {};
    for (const step of rule.medalSteps) if (step && step.chancePct >= 100 && step.goldCost === undefined) steps[step.from] = step.to;
    return { size: rule.size, steps };
  }

  const hud = state.hud, progress = state.progress;
  // O jogo guarda dados da torre (descanso dos Pokémon) e da Praça o tempo todo. Só está lá dentro com subida ou sessão aberta.
  const tower = state.dungeon, climbing = !!tower && ((typeof tower.cl === 'string' && tower.cl.length > 0) || tower.r !== undefined);
  const inPlaza = !!state.magicPlaza && state.magicPlaza.ph === 'open';
  if (command.type === 'snapshot') {
    if (state.screen !== 'game' || !hud || !progress || !characterId) return { ok: false, reason: 'offline' };
    const goals = command.goals === true ? await connectGoals(game) : null;
    let savedTeams = [];
    try {
      const teams = JSON.parse(scope.localStorage.getItem(`pokeidle:party-presets:v1:${characterId}`) || '[]');
      for (const team of Array.isArray(teams) ? teams : []) for (const uid of team && Array.isArray(team.uids) ? team.uids : []) savedTeams.push(uid);
    } catch { savedTeams = null; }
    let favorites = [];   // as ★ marcadas na tela do Codex do jogo; aqui só se lê
    try {
      const list = JSON.parse(scope.localStorage.getItem(`pokeidle:codexFavorites:${characterId}`) || '[]');
      if (Array.isArray(list)) favorites = list.filter((id) => typeof id === 'string').slice(0, 1000);
    } catch { favorites = []; }
    const mon = (value) => ({ uid: value.uid, species: value.species, essence: value.essence, level: value.level, refine: value.refine || 0, potential: value.potential,
      sellValue: value.sellValue, shiny: value.shiny === true, inParty: value.inParty === true, active: value.active === true, locked: value.locked === true,
      guildLoanId: value.guildLoanId, stars: value.stars, boost: value.boost, workerProfession: value.workerProfession, held: value.held, tm: value.tm, spellForge: value.spellForge ? 1 : undefined, hp: value.hp });
    let extra = {};
    if (goals) {
      const attackOf = (value) => { try { return goals.attack ? goals.attack(value) : value.moveType; } catch { return undefined; } };
      const tasks = {}, bestiary = {};
      for (const [id, value] of Object.entries(progress.tasks || {})) tasks[id] = { progress: value && value.progress, completed: value && value.completed };
      for (const [name, value] of Object.entries(progress.bestiary || {})) bestiary[name] = { kills: value && value.kills };
      extra = { money: hud.money, tasks, bestiary, route: hud.routeSpeciesA && hud.routeSpeciesB ? [hud.routeSpeciesA, hud.routeSpeciesB] : null, team: (hud.party || []).map((value) => ({ ...mon(value), atk: value.atk, attackType: attackOf(value) })) };
    }
    const registered = {};
    for (const id of progress.codexRegistered || []) registered[id] = 1 + (Number((progress.codexMedalLevels || {})[id]) || 0);
    const busy = state.groupHomeMirror ? 'em sala de grupo' : state.boss ? 'na sala do chefe' : climbing ? 'na torre' : state.raid ? 'em raid'
      : inPlaza ? 'na Praça Mágica' : state.trade && state.trade.selfOfferUids && state.trade.selfOfferUids.size ? 'em troca com outro jogador' : null;
    const sell = state.autoSellFilter;
    const filter = sell && sell.essence && sell.potential ? { protectShiny: { enabled: !!(sell.protectShiny && sell.protectShiny.enabled) }, essence: { enabled: sell.essence.enabled === true, minEssence: sell.essence.minEssence }, potential: { enabled: sell.potential.enabled === true, minPotential: sell.potential.minPotential } } : null;
    const receipt = (value) => value ? { id: value.id, uid: value.uid, item: value.item, from: value.from, to: value.to, target: value.target, dust: value.dust, broke: value.broke, broken: value.broken, reached: value.reached, stop: value.stop } : null;
    const chat = Array.isArray(state.chat) ? state.chat.filter((line) => line && (line.kind === 'system' || line.channel === 'system')).slice(-1)[0] : null;
    return { ok: true, characterId: String(characterId), hunt: state.hunt, busy, savedTeams, favorites,
      box: (hud.box || []).map(mon), depot: (hud.depot || []).map(mon), party: (hud.party || []).map((value) => ({ uid: value.uid, hp: value.hp })),
      bag: hud.bag || {}, stash: hud.stash || {}, bagRefined: hud.bagRefined || {}, bagLocks: [...(hud.bagLocks || [])], registered,
      bagBound: hud.bagBound || {}, bagReserved: hud.bagReserved || {}, combine: combineRule(),
      combineReceipt: state.medalCombineBatchReceipt ? { id: state.medalCombineBatchReceipt.id, done: state.medalCombineBatchReceipt.done, trail: state.medalCombineBatchReceipt.trail } : null,
      trainerLevel: hud.trainerLevel, pauseWildCatch: state.pauseWildCatch === true, pauseShinyCatch: state.pauseShinyCatch === true, catchMaxTier: Number.isFinite(state.catchMaxTier) ? state.catchMaxTier : null,
      rotation: !!(state.simHuntRotation && state.simHuntRotation.enabled), autoSell: { items: [...(state.autoSellItems || [])], filter },
      breakReceipt: state.stoneBreakReceipt ? { id: state.stoneBreakReceipt.id, stones: state.stoneBreakReceipt.stones, dust: state.stoneBreakReceipt.dust } : null,
      monReceipt: receipt(state.monRefineReceipt), itemReceipt: receipt(state.itemRefineReceipt), lastMessage: chat ? String(chat.text || '').slice(0, 200) : '', ...extra };
  }

  const SURE_STONE = /^boost_stone_[a-z]+_[a-z]+_[a-z0-9]+_sure$/;
  const SHOP_KINDS = ['potion', 'revive', 'ball'];
  if (command.type === 'shop') {
    // Só o que a Loja vende por ouro, com o preço do próprio jogo.
    if (state.screen !== 'game' || !hud || !hud.bag || !characterId || !game.items || !Number.isFinite(hud.money)) return { ok: false, reason: 'offline' };
    const units = (map, id) => Number(map && map[id]) || 0;
    const items = Object.values(game.items).filter((item) => item && SHOP_KINDS.includes(item.kind) && Number.isSafeInteger(item.buy) && item.buy > 0)
      .map((item) => ({ id: item.id, name: game.texts && game.texts[`item.name.${item.id}`] || item.name, kind: item.kind, price: item.buy, heal: item.heal && item.heal.amount, mult: item.catchMult, weak: item.kind === 'ball' && !!(item.minCatchTier || item.maxShinyTier), groupOnly: item.duoOnly === true, have: units(hud.bag, item.id), stash: units(hud.stash, item.id) }));
    return { ok: true, characterId: String(characterId), money: hud.money, items, trading: !!(state.trade && state.trade.selfOfferUids && state.trade.selfOfferUids.size),
      busy: !!(state.groupHomeMirror || state.boss || climbing || state.raid || inPlaza) };
  }

  // Um pedido só vale para a conta e o personagem para os quais foi decidido.
  if (!characterId || String(characterId) !== command.characterId) return { ok: false, reason: 'character' };
  const sent = (result) => ({ ok: !!result && (result.sent === true || result.ok === true), reason: result && result.reason ? String(result.reason).slice(0, 200) : '' });
  switch (command.type) {
    case 'registerMon': return sent(state.registerCodex(command.entryId, command.uid));
    case 'registerItem': return sent(command.item ? state.registerCodex(command.entryId, undefined, command.item) : state.registerCodex(command.entryId));
    case 'refineMon': return sent(state.refineMon(command.uid, command.from, command.target));
    case 'refineItem': return sent(state.refineItem(command.item, command.from, command.have, command.target, command.count));
    // Estas duas devolvem a prévia local, não o envio: quem confirma é o estado seguinte.
    case 'withdraw': state.stashWithdraw(command.item, command.qty); return { ok: true, reason: '' };
    case 'fromDepot': state.swapFromDepot(command.uid); return { ok: true, reason: '' };
    case 'hunt': state.setHunt(command.hunt); return { ok: true, reason: '' };
    case 'switch': state.switchActive(command.uid); return { ok: true, reason: '' };
    case 'gather': {
      // Secret Place e Garden: a dupla vem do painel; as bolas são as que a pessoa já deixou salvas no jogo para essa mesma dupla.
      const pair = Array.isArray(command.pair) ? command.pair : [], hunt = state.hunts.find((item) => item.id === command.hunt && item.routeMode === 'gather');
      if (!hunt || pair.length !== 2 || pair[0] === pair[1] || !pair.every((name) => typeof name === 'string' && game.species[name])) return { ok: false, reason: 'dupla ou hunt inválida' };
      const options = { routeSpecies: [pair[0], pair[1]] };
      try {
        const own = JSON.parse(scope.localStorage.getItem(`pokeidle:route-species-preset:v1:${characterId}:${hunt.id}`) || 'null');
        if (own && Array.isArray(own.pair) && own.pair[0] === pair[0] && own.pair[1] === pair[1]) {
          if (own.balls && typeof own.balls === 'object' && Object.keys(own.balls).length) options.routeBalls = own.balls;
          if (own.shinyOnly === 'A' || own.shinyOnly === 'B') options.routeShinyOnly = own.shinyOnly;
        }
      } catch { /* sem bolas salvas: o jogo usa as gerais */ }
      state.setHunt(hunt.id, options);
      return { ok: true, reason: '' };
    }
    // Só a pedra garantida: a de chance nunca é fabricada nem usada.
    case 'craftBoost': {
      if (!SURE_STONE.test(String(command.stone)) || !Array.isArray(command.materials) || !command.materials.length || command.materials.length > 3 || !command.materials.every((item) => typeof item === 'string')) return { ok: false, reason: 'command' };
      return sent(state.craftBoostStone(command.stone, command.materials));
    }
    case 'applyBoost': {
      if (!SURE_STONE.test(String(command.stone)) || !hud || !(hud.box || []).some((mon) => mon.uid === command.uid && mon.guildLoanId == null)) return { ok: false, reason: 'command' };
      return sent(state.applyBoostStone(command.uid, command.stone));
    }
    case 'buy': {
      const item = game.items && game.items[command.item], qty = command.qty;
      if (!item || !SHOP_KINDS.includes(item.kind) || !(item.buy > 0)) return { ok: false, reason: 'a Loja não vende este item' };
      if (item.buy !== command.price) return { ok: false, reason: 'o preço mudou' };
      if (!Number.isSafeInteger(qty) || qty < 1 || qty > 50000 || !hud || !(hud.money >= qty * item.buy)) return { ok: false, reason: 'ouro ou quantidade inválida' };
      state.tradeItem('buy', command.item, qty);   // a resposta local não diz se foi: quem confirma é a mochila
      return { ok: true, reason: '' };
    }
    case 'breakStones': return sent(state.breakEvolutionStones(command.stones));
    case 'combineMedals': {
      const { item, groups } = command, medal = /^medal_[a-z0-9_]+_(bronze|silver|gold)$/.exec(String(item)), rule = combineRule();
      if (!medal || !rule || !rule.steps[medal[1]]) return { ok: false, reason: 'o jogo não garante a combinação agora' };
      if (!Number.isSafeInteger(groups) || groups < 1 || groups > 10 || !hud || !((hud.bag || {})[item] >= groups * rule.size) || (hud.bagLocks || []).includes(item)) return { ok: false, reason: 'faltam medalhas iguais livres' };
      return sent(state.combineMedalsBatch(Array(groups).fill(item)));
    }
    case 'setting': {
      const done = { ok: true, reason: '' };
      if (command.key === 'items') state.setAutoSellItems(command.items, command.on === true);
      else if (command.key === 'filter') state.setAutoSellFilter(command.value);
      else if (command.key === 'pauseWildCatch') state.setPauseWildCatch(command.value === true);
      else if (command.key === 'pauseShinyCatch') state.setPauseShinyCatch(command.value === true);
      else if (command.key === 'catchMaxTier') state.setCatchMaxTier(command.value);
      else if (command.key === 'rotation') state.updateHuntRotation({ enabled: command.value === true });
      else return { ok: false, reason: 'command' };
      return done;
    }
    default: return { ok: false, reason: 'command' };
  }
}

function bridgeScript(command) {
  return `(${codexBridge.toString()})(${JSON.stringify(command)}, (url) => import(url))`;
}

const BRIDGE_TIMEOUT_MS = 15000;
function runInPage(game, command, isGameUrl) {
  const contents = game.view.webContents;
  if (contents.isDestroyed() || !isGameUrl(contents.getURL())) return Promise.resolve({ ok: false, reason: 'offline' });
  let timeout;
  const late = new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('o jogo demorou para responder')), BRIDGE_TIMEOUT_MS); });
  return Promise.race([contents.executeJavaScript(bridgeScript(command)), late]).finally(() => clearTimeout(timeout));
}

module.exports = { bridgeScript, codexBridge, runInPage };
