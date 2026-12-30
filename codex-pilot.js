'use strict';

// Piloto do Codex de uma tela: um pedido por vez, e só segue quando o estado do jogo confirma o anterior.
const { nextStep, lineQueue, doneLines, buildIndex, settingsStep, afterSettings, medalName, UNSURE } = require('./codex-logic');

const CONFIRM_MS = 25000;       // sem confirmação nesse prazo, o pedido é dado como perdido
const BLOCK_MS = 10 * 60000;    // quanto espera antes de insistir no que falhou
const NO_DROP_MS = 30 * 60000;  // caçando item sem ganhar nada: tenta a próxima fonte
const MAX_UNCONFIRMED = 3;
const FAINT_TICKS = 4;

function createPilot(options) {
  const { bridge, now = Date.now, onChange = () => {}, observed = () => ({}), sources = {}, onKept = () => {}, onLines = () => {}, lineLabel = (id) => id, mayAct = () => '' } = options;
  const pilot = { running: false, status: 'Parado', detail: '', characterId: null, lines: [], options: {}, kept: {}, log: [], totals: { registered: 0, refined: 0, broken: 0, dust: 0 }, world: null, state: null };
  let pending = null, blocks = {}, unconfirmed = 0, faint = 0, homeHunt = null, pilotHunt = null, watch = null, busy = false, gone = 0, settled = 0, unsure = false, finished = false, cleared = false, misses = 0, refused = new Set();   // cleared = as marcadas acabaram porque todas completaram

  function say(text, kind = 'info') { pilot.log.unshift({ at: now(), text, kind }); pilot.log.length = Math.min(pilot.log.length, 120); }
  function status(text, detail = '') { if (pilot.status !== text || pilot.detail !== detail) { pilot.status = text; pilot.detail = detail; onChange(); } }
  function block(key, reason) { blocks[key] = { reason, until: now() + BLOCK_MS }; }
  function activeBlocks() {
    const active = {};
    for (const [key, value] of Object.entries(blocks)) if (value.until > now()) active[key] = value.reason; else delete blocks[key];
    return active;
  }
  function stop(reason, kind = 'warn') {
    if (!pilot.running) return;
    pilot.running = false; pilotHunt = null; watch = null;
    // O pedido já enviado segue no jogo; ele é conferido se o piloto voltar.
    say(reason, kind); status('Parado', reason); onChange();
  }
  function start() {
    if (pilot.running) return;
    pilot.running = true; blocks = {}; unconfirmed = 0; faint = 0; pilotHunt = null; watch = null;
    unsure = false; finished = false; cleared = false; misses = 0; refused = new Set();
    homeHunt = pilot.state ? pilot.state.hunt : null;
    say('Piloto ligado.'); status('Conferindo…'); onChange();
  }

  // Linha completa não precisa mais de marcação: sai sozinha, com o piloto ligado ou não.
  function unmarkDone(state) {
    const done = doneLines(pilot.world, state, pilot.lines);
    if (!done.length) return;
    pilot.lines = pilot.lines.filter((id) => !done.includes(id)); cleared = !pilot.lines.length;
    const names = done.slice(0, 4).map(lineLabel).join(', ') + (done.length > 4 ? ` e mais ${done.length - 4}` : '');
    say(done.length > 1 ? `Linhas completas, desmarcadas: ${names}.` : `Linha completa, desmarcada: ${names}.`, 'ok'); onLines(); onChange();
  }
  const monName = (mon) => `${mon.shiny ? 'Shiny ' : ''}${mon.species}${mon.level ? ` Nv. ${mon.level}` : ''}`;
  const findMon = (state, uid) => state.box.find((mon) => mon.uid === uid);
  const itemName = (id) => pilot.world && (pilot.world.itemNames && pilot.world.itemNames[id] || medalName(id, pilot.world.index && pilot.world.index.names)) || id;
  const huntName = (id) => { const hunt = (pilot.world && pilot.world.hunts || []).find((item) => item.id === id); return hunt && hunt.name || id; };
  const itemList = (ids) => { const names = ids.slice(0, 4).map(itemName); return names.join(', ') + (ids.length > 4 ? ` e mais ${ids.length - 4}` : ''); };
  function keep(kept) { pilot.kept = kept; settled = 0; onKept(); }
  const SETTING_TEXT = {
    filter: ['Ajustou a venda automática de Pokémon para não vender o que a linha pede.', 'A venda automática de Pokémon voltou a ser como era.'],
    pauseWildCatch: ['Religou a captura de Pokémon comuns.', 'A captura de comuns voltou a ficar pausada.'],
    pauseShinyCatch: ['Religou a captura de shiny.', 'A captura de shiny voltou a ficar pausada.'],
    catchMaxTier: ['Abriu o filtro de tier das bolas para capturar o que a linha pede.', 'O filtro de tier das bolas voltou a ser como era.'],
    rotation: ['Desligou a rotação de hunts.', 'A rotação de hunts voltou a ficar ligada.'],
  };
  function settingValue(state, key) { return key === 'filter' ? state.autoSell.filter : state[key]; }
  const units = (state, item) => { let total = Number(state.bag[item]) || 0; for (const key of Object.keys(state.bagRefined)) if (key.startsWith(item + '+')) total += Number(state.bagRefined[key]) || 0; return total; };

  const stock = (state, item) => units(state, item) + (Number(state.stash[item]) || 0);
  // O registro pode chegar antes da mochila: sem ver o item sair dela, ele seria oferecido de novo em outra linha.
  const handedOver = (step, before, state) => step.mon ? !findMon(state, step.mon.uid) : stock(state, step.item) < stock(before, step.item);
  // null = ainda sem resposta; senão { ok, text }
  function outcome(state) {
    const step = pending.step, before = pending.before;
    if (step.type === 'register') {
      const value = state.registered[step.entryId] || 0;
      if (step.replace ? value > (before.registered[step.entryId] || 0) : value > 0) {
        if (!handedOver(step, before, state) && now() - pending.at < 8000) return null;
        pilot.totals.registered++; return { ok: true, text: `Registrou ${step.mon ? monName(step.mon) : `${step.qty}× ${itemName(step.item)}`} no Codex${step.other ? ', em uma linha desmarcada' : ''}.` };
      }
      return null;
    }
    if (step.type === 'refineMon') {
      const receipt = state.monReceipt, mon = findMon(state, step.mon.uid);
      const fresh = receipt && receipt.uid === step.mon.uid && receipt.id !== (before.monReceipt && before.monReceipt.id);
      if (!fresh && mon && (mon.refine || 0) === step.from) return null;
      if (fresh && receipt.broke !== true && !mon) return null;      // o recibo chegou antes da box
      if (fresh && receipt.broke === true && mon) return null;
      const spent = fresh ? Number(receipt.dust) || 0 : 0;
      pilot.totals.dust += spent;
      const dust = spent ? ` Pó gasto: ${spent}.` : '';
      if (!mon) { pilot.totals.broken++; return { ok: true, lost: true, text: `${monName(step.mon)} quebrou no refino.${dust}` }; }
      pilot.totals.refined++;
      return { ok: true, text: `${monName(mon)} chegou a +${mon.refine || 0}.${dust}` };
    }
    if (step.type === 'refineItem') {
      const receipt = state.itemReceipt;
      const fresh = receipt && receipt.item === step.item && receipt.id !== (before.itemReceipt && before.itemReceipt.id);
      if (!fresh) return null;
      const reached = Number(receipt.reached) || 0, broken = Number(receipt.broken) || 0;
      if (units(state, step.item) !== units(before, step.item) - broken) { if (now() - pending.at < 8000) return null; }
      pilot.totals.dust += Number(receipt.dust) || 0; pilot.totals.refined += reached; pilot.totals.broken += broken;
      return { ok: true, lost: reached === 0, text: `${itemName(step.item)}: ${reached} chegaram a +${step.target}, ${broken} quebraram. Pó gasto: ${Number(receipt.dust) || 0}.${step.other ? ' Era para uma linha desmarcada.' : ''}` };
    }
    if (step.type === 'withdraw') {
      if ((Number(state.bag[step.item]) || 0) <= (Number(before.bag[step.item]) || 0) || (Number(state.stash[step.item]) || 0) >= (Number(before.stash[step.item]) || 0)) return null;
      return { ok: true, text: `Tirou ${itemName(step.item)} do stash.` };
    }
    if (step.type === 'combine') {
      const receipt = state.combineReceipt;
      if (!receipt || receipt.id === (before.combineReceipt && before.combineReceipt.id)) return null;
      const trail = String(receipt.trail || ''), made = trail.split('1').length - 1, failed = trail.split('0').length - 1;
      if (trail.length !== step.groups) return null;   // resposta de uma combinação que não é esta
      // A mochila pode chegar depois da resposta: sem ver a mudança nela, o piloto combinaria outras quatro à toa.
      const had = (item) => Number(before.bag[item]) || 0, has = (item) => Number(state.bag[item]) || 0;
      if (made && !failed && has(step.item) >= had(step.item) && has(step.to) <= had(step.to)) return null;
      if (made < step.groups) block('combine', 'o jogo não completou a combinação');
      // Só se combina com chance de 100%: se uma falhou, a regra do jogo mudou. Não insiste até o piloto ser ligado de novo.
      if (failed) { blocks.combine.until = Infinity; return { ok: true, lost: true, text: `Uma combinação falhou, e isso não devia acontecer: ${failed * step.size}× ${itemName(step.item)} não viraram ${itemName(step.to)}. Parei de combinar.` }; }
      if (!made) return { ok: true, lost: true, text: `O jogo recusou combinar ${itemName(step.item)}. Nada foi gasto.` };
      return { ok: true, text: `Combinou ${made * step.size}× ${itemName(step.item)} em ${made}× ${itemName(step.to)}.${step.other ? ' Era para uma linha desmarcada.' : ''}` };
    }
    if (step.type === 'fromDepot') return findMon(state, step.mon.uid) ? { ok: true, text: `Tirou ${monName(step.mon)} do depósito.` } : null;
    if (step.type === 'hunt') return state.hunt === step.hunt ? { ok: true, text: `Foi para a hunt ${step.huntName}.` } : null;
    if (step.type === 'breakStones') {
      const receipt = state.breakReceipt;
      if (!receipt || receipt.id === (before.breakReceipt && before.breakReceipt.id)) return null;
      return { ok: true, text: `Quebrou ${receipt.stones} stones que sobravam e ganhou ${receipt.dust} de Pó de Pedra.` };
    }
    if (step.type === 'setting') {
      if (step.key === 'items') {
        if (!step.items.every((item) => state.autoSell.items.includes(item) === step.on)) return null;
        if (step.restore) keep(step.kept);
        return { ok: true, text: step.on ? `Venda automática religada: ${itemList(step.items)}.` : `Venda automática desligada para: ${itemList(step.items)}.` };
      }
      if (JSON.stringify(settingValue(state, step.key)) !== JSON.stringify(step.value)) return null;
      if (step.restore) keep(step.kept);
      return { ok: true, text: SETTING_TEXT[step.key][step.restore ? 1 : 0] };
    }
    return { ok: true, text: '' };
  }

  function commandFor(step) {
    switch (step.type) {
      case 'register': return step.mon ? { type: 'registerMon', entryId: step.entryId, uid: step.mon.uid } : { type: 'registerItem', entryId: step.entryId, item: step.chooseItem ? step.item : undefined };
      case 'refineMon': return { type: 'refineMon', uid: step.mon.uid, from: step.from, target: step.target };
      case 'refineItem': return { type: 'refineItem', item: step.item, from: step.from, have: step.have, target: step.target, count: step.count };
      case 'withdraw': return { type: 'withdraw', item: step.item, qty: step.qty };
      case 'combine': return { type: 'combineMedals', item: step.item, groups: step.groups };
      case 'fromDepot': return { type: 'fromDepot', uid: step.mon.uid };
      case 'hunt': return { type: 'hunt', hunt: step.hunt };
      case 'breakStones': return { type: 'breakStones', stones: step.stones };
      case 'setting': return step.key === 'items' ? { type: 'setting', key: 'items', items: step.items, on: step.on } : { type: 'setting', key: step.key, value: step.value };
      default: return null;
    }
  }
  const DOING = { register: 'Registrando no Codex', refineMon: 'Refinando', refineItem: 'Refinando', withdraw: 'Tirando do stash', combine: 'Combinando medalhas', fromDepot: 'Tirando do depósito', hunt: 'Trocando de hunt', breakStones: 'Quebrando stones', setting: 'Ajustando o jogo' };

  async function send(step, state) {
    // O valor original é guardado antes do envio, para nunca se perder; na volta, só é esquecido depois de confirmado.
    if (step.type === 'setting' && !step.restore) keep(step.kept);
    pending = { step, before: state, at: now() };
    status(DOING[step.type], step.type === 'hunt' ? step.huntName : step.mon ? monName(step.mon) : step.item ? itemName(step.item) : step.type === 'breakStones' ? `${step.total} que sobram` : '');
    const answer = await bridge({ ...commandFor(step), characterId: pilot.characterId });
    if (answer && answer.ok) { if (step.type === 'hunt') pilotHunt = step.hunt; return; }
    pending = null;
    fail(step, answer && answer.reason || 'sem conexão com o jogo');
  }
  function fail(step, reason) {
    if (step.other) {   // linha desmarcada: a recusa não pode parar o trabalho das marcadas
      block('entry:' + step.entryId, `O jogo não aceitou: ${reason}`);
      if (!refused.has(step.entryId)) say(`${DOING[step.type]}, em uma linha desmarcada: não deu certo (${reason}).`, 'warn');
      refused.add(step.entryId);
      if (step.dust) block('dust:stash', reason);
      if (++misses >= MAX_UNCONFIRMED) { misses = 0; block('others', reason); }
      return;
    }
    unconfirmed++;
    if (step.type === 'hunt') { block('hunt:' + step.hunt, reason); pilotHunt = null; }
    else if (step.type === 'setting') block('setting:' + step.key, reason);
    else if (step.type === 'breakStones') block('dust:break', reason);
    else if (step.type === 'combine') block('combine', reason);
    else block('entry:' + step.entryId, `O jogo não aceitou: ${reason}`);
    if (step.dust) block('dust:stash', reason);
    say(`${DOING[step.type]}: não deu certo (${reason}).`, 'warn');
    if (unconfirmed >= MAX_UNCONFIRMED) stop('Três pedidos seguidos ficaram sem confirmação. Confira o jogo antes de ligar de novo.');
  }

  const plan = (state, active) => nextStep(pilot.world, afterSettings(state, active), pilot.lines, pilot.options, active);
  // As linhas marcadas na ordem do piloto. now = nesta hunt ou neste pedido; parado ou esperando, nenhuma está em andamento.
  function queue() {
    const active = pilot.running ? activeBlocks() : {}, rows = lineQueue(pilot.world, afterSettings(pilot.state, active), pilot.lines, pilot.options, active);
    if (!pilot.running || pilot.status === 'Esperando') return rows.map((row) => ({ ...row, now: false }));
    const step = pending && pending.step, acting = step && step.line && step.type !== 'hunt' ? step.line : rows.length && rows[0].act ? rows[0].id : null;
    // Entregar ou refinar leva segundos e o time segue caçando: quem está na hunt atual continua em andamento.
    return rows.map((row) => ({ ...row, acting: row.id === acting, now: row.id === acting || (!!row.hunt && row.hunt.round === 0 && (acting === null || row.hunt.hunt.id === pilot.state.hunt)) }));
  }
  function watchHunt(step, state) {
    if (step.need === undefined || step.have === undefined) return;
    const key = `${step.entryId}@${step.hunt}`;
    if (!watch || watch.key !== key || step.have > watch.have) { watch = { key, have: step.have, at: now() }; return; }
    // Pokémon depende de captura e essência; só item parado indica fonte errada.
    if (step.need <= 1 || now() - watch.at <= NO_DROP_MS) return;
    watch = null;
    // Só larga a fonte se houver outra: item raro com uma fonte só é questão de paciência.
    const source = `source:${step.entryId}:${step.hunt}`;
    const other = plan(state, { ...activeBlocks(), [source]: 'não caiu nada' });
    if (other.type !== 'hunt') return;
    block(source, 'não caiu nada'); say(`30 minutos sem cair o item em ${huntName(step.hunt)}. Vou tentar outra fonte.`, 'warn');
  }

  async function decide(state) {
    const wait = mayAct();   // outro piloto desta tela ainda devolvendo os ajustes do jogo
    if (wait) { status('Esperando', wait); return; }
    if (state.busy) { status('Esperando', `Você está ${state.busy}.`); return; }
    if (state.savedTeams === null) { status('Esperando', 'Não consegui ler seus times salvos, então não vou mexer em Pokémon.'); return; }
    // Com a rotação ligada quem trocou foi o jogo: ela é desligada logo abaixo.
    if (pilotHunt && state.hunt !== pilotHunt && !state.rotation) { stop('Você trocou de hunt, então o piloto parou para não atrapalhar.', 'info'); return; }
    if (homeHunt === null) homeHunt = state.hunt;
    const down = state.party.length > 0 && state.party.every((mon) => Number(mon.hp) <= 0);
    faint = down ? faint + 1 : 0;
    if (pilotHunt && faint >= FAINT_TICKS) {
      const failed = pilotHunt; faint = 0; block('hunt:' + failed, 'o time caiu lá');
      say(`O time todo caiu em ${huntName(failed)}. Vou evitar essa hunt por 10 minutos.`, 'warn');
    }
    const step = plan(state, activeBlocks());
    if (pilot.lines.length) cleared = false;
    else if (cleared && step.type === 'idle') Object.assign(step, { type: 'complete', reason: 'Todas as linhas marcadas estão completas.' });
    else if (cleared && step.type === 'watch') step.complete = true;
    if (!unsure && (step.notes || []).includes(UNSURE)) { unsure = true; say(UNSURE, 'warn'); }
    const doing = step.under || step.type;   // antes de cuidar das desmarcadas, o jogo já fica ajustado para a caça das marcadas
    if (['hunt', 'hunting', 'blocked', 'breakStones'].includes(doing)) {
      const waits = activeBlocks();
      if (doing === 'blocked') waits['setting:rotation'] = 'sem hunt para escolher';   // a rotação só sai quando o piloto precisa da hunt
      const setting = settingsStep(pilot.world, state, pilot.lines, pilot.options, pilot.kept, waits, step.hunt || state.hunt);
      if (setting) { await send(setting, state); return; }
    }
    if (step.type === 'watch') {
      if (step.complete && !finished) { finished = true; say('Todas as linhas marcadas estão completas. Sigo registrando o que você já tiver para as outras.', 'ok'); }
      if (pilotHunt && homeHunt && homeHunt !== state.hunt) { await send({ type: 'hunt', hunt: homeHunt, huntName: huntName(homeHunt), entryId: 'home' }, state); return; }
      pilotHunt = homeHunt = null;   // daqui em diante a hunt é escolha sua
      if (!await giveBack(state) && pending) return;
      status('De olho', step.reason); return;
    }
    if (!step.other) finished = false;
    if (step.type === 'complete') {
      if (pilotHunt && homeHunt && homeHunt !== state.hunt) { const target = homeHunt; homeHunt = null; await bridge({ type: 'hunt', hunt: target, characterId: pilot.characterId }); say('Voltou para a hunt em que você estava.'); }
      stop(step.reason, 'ok'); return;
    }
    if (step.type === 'idle') { stop(step.reason, 'info'); return; }
    if (step.type === 'blocked') {
      if (pilotHunt && homeHunt && homeHunt !== state.hunt && faint === 0 && blocks['hunt:' + pilotHunt]) { await send({ type: 'hunt', hunt: homeHunt, huntName: huntName(homeHunt), entryId: 'home' }, state); return; }
      status('Esperando', step.reason); return;
    }
    if (step.type === 'hunting') { watchHunt(step, state); status('Caçando', `${huntName(step.hunt)}${step.need > 1 ? ` · ${step.have} de ${step.need}` : ''}${step.reason ? ` · ${step.reason}` : ''}`); return; }
    if (step.type === 'hunt' && state.rotation) { status('Esperando', 'A rotação de hunts do jogo está ligada. Desligue-a para o piloto escolher a hunt.'); return; }
    await send(step, state);
  }

  // Devolve os ajustes do jogo que o piloto tinha mudado. true = nada mais a devolver.
  async function giveBack(state) {
    if (!Object.keys(pilot.kept).length) return true;
    const active = activeBlocks(), step = settingsStep(pilot.world, state, [], pilot.options, pilot.kept, active);
    if (step) { settled = 0; await send(step, state); return false; }
    // Duas leituras seguidas sem nada a devolver, para não confiar num quadro atrasado do jogo.
    if (Object.keys(active).some((key) => key.startsWith('setting:')) || ++settled < 2) return false;
    keep({}); return true;
  }
  async function restore(state) { if (!state.busy && await giveBack(state)) { status('Parado', ''); onChange(); } }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      if (!pilot.world) {
        const world = await bridge({ type: 'describe' });
        if (!world || !world.ok) { pilot.state = null; status(pilot.running ? 'Esperando' : 'Parado', 'Entre com o seu personagem no jogo.'); return; }
        pilot.world = { catalog: world.catalog, names: world.names || {}, bonusNames: world.bonusNames || {}, itemNames: world.itemNames || {}, stones: world.stones || [], shinyTiers: world.shinyTiers, hunts: world.hunts, index: buildIndex(world.catalog, world.species, world.hunts, observed(), sources) };
      }
      const state = await bridge({ type: 'snapshot' });
      if (!state || !state.ok) {
        pilot.state = null;
        if (state && state.reason === 'loading') pilot.world = null;   // a página recarregou
        if (++gone >= 1) status(pilot.running ? 'Esperando' : 'Parado', 'Entre com o seu personagem no jogo.');
        return;
      }
      gone = 0;
      if (pilot.characterId !== state.characterId) {
        if (pilot.running) stop('O personagem mudou.', 'info');
        pending = null; homeHunt = null; pilot.characterId = state.characterId; pilot.state = state;
        if (options.onCharacter) options.onCharacter(state.characterId);
        if (!pilot.running) status('Parado', '');
        onChange(); return;
      }
      pilot.state = state;
      if (pending) {
        const result = outcome(state);
        if (result) { unconfirmed = 0; if (pending.step.other) misses = 0; if (result.text) say(result.text, result.lost ? 'lost' : 'ok'); pending = null; onChange(); }
        else if (now() - pending.at > CONFIRM_MS) { const step = pending.step, message = state.lastMessage && state.lastMessage !== pending.before.lastMessage ? state.lastMessage : 'sem confirmação'; pending = null; fail(step, message); onChange(); }
        return;
      }
      unmarkDone(state);
      if (pilot.running) await decide(state);
      else if (Object.keys(pilot.kept).length) await restore(state);
      else if (pilot.detail === 'Entre com o seu personagem no jogo.') status('Parado', '');
    } catch (error) {
      pilot.state = null; pilot.world = null;
      status(pilot.running ? 'Esperando' : 'Parado', 'O jogo está carregando.');
    } finally { busy = false; }
  }

  // Desligado, sem pedido no ar e sem ajuste do jogo para devolver.
  const idle = () => !pilot.running && !pending && Object.keys(pilot.kept).length === 0;
  return Object.assign(pilot, { start, stop, tick, queue, idle, reset() { pilot.world = null; pilot.state = null; pending = null; } });
}

module.exports = { createPilot, CONFIRM_MS, BLOCK_MS, NO_DROP_MS };
