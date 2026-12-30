'use strict';

// Piloto por objetivo de uma tela (Auto Tasks, Auto Bestiário ou Autoboost): um pedido por vez, e só segue quando o jogo confirma o anterior.
const { activeOf, buildWorld, goalStep, huntName, isGather, itemName, normalizeConfig, number, protectedItems, samePair, settingStep, stockOf, taskRows, bestiaryRows } = require('./goals-logic');

const CONFIRM_MS = 25000;           // sem confirmação nesse prazo, o pedido é dado como perdido
const BLOCK_MS = 10 * 60000;        // quanto espera antes de insistir no que falhou; dobra a cada repetição
const BLOCK_MAX_MS = 80 * 60000;
const STUCK_MS = 10 * 60000;        // caçando sem nenhum abate contar
const NO_DROP_MS = 60 * 60000;      // caçando material sem cair nada: tenta outra fonte, se houver
const SWITCH_REST_MS = 60000;       // se o jogo trocou quem está na frente, espera antes de trocar de volta
const FALL_MS = 60000;
const MAX_UNCONFIRMED = 3;
const FAINT_TICKS = 4;
const OFFLINE = 'Entre com o seu personagem no jogo.';
const MODE_NAMES = { tasks: 'Auto Tasks', bestiary: 'Auto Bestiário', boost: 'Autoboost' };
const DOING = { hunt: 'Trocando de hunt', gather: 'Entrando na hunt de fragmentos', switch: 'Trocando quem vai na frente', craft: 'Fabricando a Boost Stone garantida', apply: 'Usando a Boost Stone', withdraw: 'Tirando do stash', setting: 'Ajustando o jogo' };

function createGoalPilot(options) {
  const { bridge, now = Date.now, onChange = () => {}, observed = () => ({}), sources = {}, onKept = () => {}, mayAct = () => '' } = options;
  const pilot = { running: false, mode: null, status: 'Parado', detail: '', step: null, characterId: null, config: normalizeConfig(null), kept: {}, log: [], totals: { tasks: 0, species: 0, boosts: 0 }, world: null, state: null };
  let pending = null, blocks = {}, fails = {}, unconfirmed = 0, faint = 0, fellAt = -Infinity, home = null, pilotHunt = null, watch = null, lastSwitch = null, busy = false, settled = 0, done = null;

  function say(text, kind = 'info') { pilot.log.unshift({ at: now(), text, kind }); pilot.log.length = Math.min(pilot.log.length, 120); }
  function status(text, detail = '') { if (pilot.status !== text || pilot.detail !== detail) { pilot.status = text; pilot.detail = detail; onChange(); } }
  function block(key, reason) {
    fails[key] = (fails[key] || 0) + 1;
    blocks[key] = { reason, until: now() + Math.min(BLOCK_MAX_MS, BLOCK_MS * 2 ** (fails[key] - 1)) };
  }
  function activeBlocks() {
    const active = {};
    for (const [key, value] of Object.entries(blocks)) if (value.until > now()) active[key] = value.reason; else delete blocks[key];
    return active;
  }
  const label = () => MODE_NAMES[pilot.mode] || 'piloto';
  function clear() { blocks = {}; fails = {}; unconfirmed = 0; faint = 0; fellAt = -Infinity; watch = null; lastSwitch = null; done = null; }
  function stop(reason, kind = 'warn') {
    if (!pilot.running) return;
    pilot.running = false; pilot.step = null; pilotHunt = null; clear();
    say(reason, kind); status('Parado', reason); onChange();
  }
  function start(mode) {
    if (!MODE_NAMES[mode] || (pilot.running && pilot.mode === mode)) return;
    if (pilot.running) say(`O ${MODE_NAMES[pilot.mode]} parou porque você ligou o ${MODE_NAMES[mode]}.`);
    else { home = null; pilotHunt = null; }
    pilot.running = true; pilot.mode = mode; pilot.step = null; clear();
    say(`${MODE_NAMES[mode]} ligado.`); status('Conferindo…'); onChange();
  }
  function keep(kept) { pilot.kept = kept; onKept(); }
  const idle = () => !pilot.running && !pending && Object.keys(pilot.kept).length === 0;
  // O que impede este modo de começar; '' = pode ligar.
  function problem(mode) {
    if (!pilot.world || !pilot.state) return OFFLINE;
    const step = goalStep(pilot.world, pilot.state, mode, pilot.config);
    return step.type === 'idle' || step.type === 'complete' ? step.reason : '';
  }
  // A pessoa mudou a configuração: o que estava bloqueado pela escolha antiga ganha uma nova chance.
  function reconfigure(config) { pilot.config = config; blocks = {}; fails = {}; watch = null; done = null; }

  const monName = (mon) => `${mon.shiny ? 'Shiny ' : ''}${mon.species}${mon.level ? ` Nv. ${mon.level}` : ''}`;
  const itemList = (ids) => { const names = ids.slice(0, 4).map((id) => itemName(pilot.world, id)); return names.join(', ') + (ids.length > 4 ? ` e mais ${ids.length - 4}` : ''); };
  const mult = (step) => step.fighter ? ` · na frente: ${step.fighter.mon.species} (×${step.fighter.mult.toLocaleString('pt-BR')})` : '';

  // null = ainda sem resposta; senão { ok, text }
  function outcome(state) {
    const { step, before } = pending;
    if (step.type === 'hunt') return state.hunt === step.hunt ? { text: `Foi para a hunt ${step.huntName}.` } : null;
    if (step.type === 'gather') return state.hunt === step.hunt && samePair(state.route, step.pair) ? { text: `Entrou em ${step.huntName} com ${step.pair.join(' e ')}.` } : null;
    if (step.type === 'switch') { const active = activeOf(state); return active && active.uid === step.mon.uid ? { text: `Colocou ${monName(step.mon)} na frente${step.fighter ? ` (×${step.fighter.mult.toLocaleString('pt-BR')} em ${step.huntName})` : ''}.` } : null; }
    if (step.type === 'craft') return stockOf(state, step.stone) > stockOf(before, step.stone) ? { text: `Fabricou uma Boost Stone garantida por ${number(step.gold)} de ouro.` } : null;
    if (step.type === 'apply') {
      const mon = state.box.find((item) => item.uid === step.mon.uid);
      if (!mon || !((Number(mon.boost) || 0) > step.from)) return null;
      pilot.totals.boosts += mon.boost - step.from;
      return { text: `${mon.species} chegou a +${mon.boost} de Boost.` };
    }
    if (step.type === 'withdraw') return (Number(state.bag[step.item]) || 0) > (Number(before.bag[step.item]) || 0) ? { text: 'Tirou a Boost Stone do stash.' } : null;
    if (step.key === 'items') {
      if (!step.items.every((item) => state.autoSell.items.includes(item) === step.on)) return null;
      if (step.restore) keep(step.kept);
      return { text: step.on ? `Venda automática religada: ${itemList(step.items)}.` : `Venda automática desligada para: ${itemList(step.items)}.` };
    }
    if (state.rotation !== step.value) return null;
    if (step.restore) keep(step.kept);
    return { text: step.restore ? 'A rotação de hunts voltou a ficar ligada.' : 'Desligou a rotação de hunts.' };
  }
  function commandFor(step) {
    switch (step.type) {
      case 'hunt': return { type: 'hunt', hunt: step.hunt };
      case 'gather': return { type: 'gather', hunt: step.hunt, pair: step.pair };
      case 'switch': return { type: 'switch', uid: step.mon.uid };
      case 'craft': return { type: 'craftBoost', stone: step.stone, materials: step.materials };
      case 'apply': return { type: 'applyBoost', uid: step.mon.uid, stone: step.stone };
      case 'withdraw': return { type: 'withdraw', item: step.item, qty: step.qty };
      default: return step.key === 'items' ? { type: 'setting', key: 'items', items: step.items, on: step.on } : { type: 'setting', key: step.key, value: step.value };
    }
  }
  async function send(step, state) {
    // O valor original é guardado antes do envio, para nunca se perder; na volta, só é esquecido depois de confirmado.
    if (step.type === 'setting' && !step.restore) keep(step.kept);
    pending = { step, before: state, at: now() };
    status(DOING[step.type], step.huntName || (step.mon ? monName(step.mon) : ''));
    const answer = await bridge({ ...commandFor(step), characterId: pilot.characterId });
    if (answer && answer.ok) {
      if (step.type === 'hunt' || step.type === 'gather') pilotHunt = step.hunt;
      if (step.type === 'switch') lastSwitch = { hunt: state.hunt, at: now() };
      return;
    }
    pending = null;
    fail(step, answer && answer.reason || 'sem conexão com o jogo');
  }
  function fail(step, reason) {
    unconfirmed++;
    if (step.type === 'hunt' || step.type === 'gather') { block('hunt:' + step.hunt, reason); pilotHunt = null; }
    else if (step.type === 'switch') block('switch:' + step.mon.uid, reason);
    else if (step.type === 'setting') block('setting:' + step.key, reason);
    else if (step.type === 'craft') block('craft', reason);
    else block('apply', reason);
    say(`${DOING[step.type]}: não deu certo (${reason}).`, 'warn');
    if (unconfirmed >= MAX_UNCONFIRMED) stop('Três pedidos seguidos ficaram sem confirmação. Confira o jogo antes de ligar de novo.');
  }

  // Conta o que ficou pronto desde a leitura anterior, para o registro.
  function celebrate(state) {
    if (pilot.mode === 'boost' || !pilot.config[pilot.mode].element) return;
    const rows = pilot.mode === 'tasks' ? taskRows(pilot.world, state, pilot.config.tasks.element) : bestiaryRows(pilot.world, state, pilot.config.bestiary.element);
    const key = `${pilot.mode}:${pilot.config[pilot.mode].element}`, finished = new Set(rows.filter((row) => row.done).map((row) => row.id));
    if (done && done.key === key) for (const row of rows) if (row.done && !done.ids.has(row.id)) {
      if (pilot.mode === 'tasks') { pilot.totals.tasks++; say(`Task de ${row.name} concluída.`, 'ok'); } else { pilot.totals.species++; say(`Bestiário de ${row.name} completo.`, 'ok'); }
    }
    done = { key, ids: finished };
  }
  function watchHunt(step, state) {
    const key = `${step.goal}@${step.hunt}`;
    if (!watch || watch.key !== key || step.have !== watch.have) { watch = { key, have: step.have, at: now() }; return; }
    const material = step.kind === 'part' || step.kind === 'stone', limit = material ? NO_DROP_MS : STUCK_MS;
    if (now() - watch.at <= limit) return;
    watch = null;
    if (material) {
      // Só larga a fonte se houver outra: material raro com uma fonte só é questão de paciência.
      const source = `source:${step.goal}:${step.hunt}`, other = goalStep(pilot.world, state, pilot.mode, pilot.config, { ...activeBlocks(), [source]: 'não caiu nada' });
      if (['idle', 'blocked'].includes(other.type) || other.hunt === step.hunt) return;
      block(source, 'não caiu nada'); say(`Uma hora sem cair ${step.what} em ${step.huntName}. Vou tentar outra fonte.`, 'warn');
      return;
    }
    block('hunt:' + step.hunt, 'nada avançou lá');
    say(`${limit / 60000} minutos em ${step.huntName} sem nada avançar. Vou dar um tempo dessa hunt.`, 'warn');
  }

  async function goHome(state) {
    const target = home; home = null; pilotHunt = null;
    if (!target || target.hunt === state.hunt) return;
    if (isGather(pilot.world, target.hunt)) { if (!target.route) return; await bridge({ type: 'gather', hunt: target.hunt, pair: target.route, characterId: pilot.characterId }); }
    else await bridge({ type: 'hunt', hunt: target.hunt, characterId: pilot.characterId });
    say('Voltou para a hunt em que você estava.');
  }

  async function decide(state) {
    const wait = mayAct();
    if (wait) { status('Esperando', wait); return; }
    if (state.busy) { status('Esperando', `Você está ${state.busy}.`); return; }
    if (!home) home = { hunt: state.hunt, route: state.route };
    const down = state.team.length > 0 && state.team.every((mon) => Number(mon.hp) <= 0);
    faint = down ? faint + 1 : 0;
    if (down) fellAt = now();
    const left = pilotHunt && state.hunt !== pilotHunt, fell = left && now() - fellAt <= FALL_MS;   // o jogo pode tirar o time caído da hunt
    if (left && !fell && !state.rotation) { stop('Você trocou de hunt, então o piloto parou para não atrapalhar.', 'info'); return; }
    if (pilotHunt && (faint >= FAINT_TICKS || fell)) {
      const failed = pilotHunt; faint = 0; fellAt = -Infinity; pilotHunt = null; block('hunt:' + failed, 'o time caiu lá');
      say(`O time todo caiu em ${huntName(pilot.world, failed)}. Vou evitar essa hunt por um tempo.`, 'warn');
    }
    celebrate(state);
    const active = activeBlocks();
    let step = goalStep(pilot.world, state, pilot.mode, pilot.config, active);
    pilot.step = step;
    if (step.type === 'complete') { await goHome(state); stop(step.reason, 'ok'); return; }
    if (step.type === 'idle') { stop(step.reason, 'info'); return; }
    if (step.type === 'blocked') {
      if (home && home.hunt !== state.hunt && active['hunt:' + state.hunt] && !isGather(pilot.world, home.hunt) && !active['hunt:' + home.hunt]) { await send({ type: 'hunt', hunt: home.hunt, huntName: huntName(pilot.world, home.hunt) }, state); return; }
      status('Esperando', step.reason); return;
    }
    const setting = settingStep(state, { items: protectedItems(pilot.world, state, pilot.mode, pilot.config) }, pilot.kept, active);
    if (setting) { await send(setting, state); return; }
    if (['hunt', 'gather'].includes(step.type) && state.rotation) { status('Esperando', 'A rotação de hunts do jogo está ligada. Desligue-a para o piloto escolher a hunt.'); return; }
    if (step.type === 'switch' && lastSwitch && lastSwitch.hunt === state.hunt && now() - lastSwitch.at < SWITCH_REST_MS) step = { ...step, type: 'hunting' };
    if (step.type === 'hunting') {
      pilotHunt = step.hunt; watchHunt(step, state);
      status('Caçando', `${step.huntName === step.what ? '' : `${step.huntName} · `}${step.what}: ${number(step.have)} de ${number(step.need)}${mult(step)}`); return;
    }
    await send(step, state);
  }

  // Piloto parado: devolve os ajustes do jogo que ele tinha mudado.
  async function restore(state) {
    if (state.busy) return;
    const active = activeBlocks(), step = settingStep(state, null, pilot.kept, active);
    if (step) { settled = 0; await send(step, state); return; }
    // Duas leituras seguidas sem nada a devolver, para não confiar num quadro atrasado do jogo.
    if (!Object.keys(active).some((key) => key.startsWith('setting:')) && ++settled >= 2) { settled = 0; keep({}); onChange(); }
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      if (!pilot.world) {
        const world = await bridge({ type: 'describeGoals' });
        if (!world || !world.ok) { pilot.state = null; status(pilot.running ? 'Esperando' : 'Parado', OFFLINE); return; }
        pilot.world = buildWorld(world, observed(), sources);
      }
      const state = await bridge({ type: 'snapshot', goals: true });
      if (!state || !state.ok) {
        pilot.state = null;
        if (state && state.reason === 'loading') pilot.world = null;   // a página recarregou
        status(pilot.running ? 'Esperando' : 'Parado', OFFLINE);
        return;
      }
      if (pilot.characterId !== state.characterId) {
        if (pilot.running) stop('O personagem mudou.', 'info');
        pending = null; home = null; pilot.characterId = state.characterId; pilot.state = state;
        if (options.onCharacter) options.onCharacter(state.characterId);
        status('Parado', ''); onChange(); return;
      }
      pilot.state = state;
      if (pending) {
        const result = outcome(state);
        if (result) { unconfirmed = 0; say(result.text, 'ok'); pending = null; onChange(); }
        else if (now() - pending.at > CONFIRM_MS) { const { step, before } = pending, message = state.lastMessage && state.lastMessage !== before.lastMessage ? state.lastMessage : 'sem confirmação'; pending = null; fail(step, message); onChange(); }
        return;
      }
      if (pilot.running) await decide(state);
      else if (Object.keys(pilot.kept).length) await restore(state);
      else if (pilot.detail === OFFLINE) status('Parado', '');
    } catch {
      pilot.state = null; pilot.world = null;
      status(pilot.running ? 'Esperando' : 'Parado', 'O jogo está carregando.');
    } finally { busy = false; }
  }

  return Object.assign(pilot, { start, stop, tick, idle, label, problem, reconfigure });
}

module.exports = { createGoalPilot, MODE_NAMES, CONFIRM_MS, BLOCK_MS, STUCK_MS, NO_DROP_MS, SWITCH_REST_MS };
