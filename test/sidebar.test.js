'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SIDEBAR_STONES, shinyBrokeRows, shinyBrokesFromState, stoneSummary } = require('../sidebar-data');
const { applyKeyedDelta } = require('../world-frame');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const main = read('main.js'), app = read('app.html'), preload = read('preload.js'), config = read('config.html');

test('barra lateral conta só pó, potential e essence, somando mochila e Stash', () => {
  const rows = stoneSummary({ stone_dust: 1200, essence_stone_rare: 3, poke_ball: 999 }, { stone_dust: 300, bottle_cap: 7 });
  assert.deepEqual(rows.map((row) => row.id), [...SIDEBAR_STONES]);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[0], { id: 'stone_dust', bag: 1200, stash: 300, total: 1500 });
  assert.deepEqual(rows[1], { id: 'bottle_cap', bag: 0, stash: 7, total: 7 });
  assert.equal(rows.find((row) => row.id === 'essence_stone_rare').total, 3);
  assert.equal(rows.find((row) => row.id === 'essence_stone_mythic').total, 0);
  assert.ok(stoneSummary(null, null).every((row) => row.total === 0));
});

test('toda pedra da barra lateral tem nome na tela', () => {
  for (const id of SIDEBAR_STONES) assert.match(app, new RegExp(`${id}:'[^']+'`));
});

test('brokes em shiny saem do maior para o menor, sem as espécies zeradas', () => {
  const brokes = shinyBrokesFromState([{ sp: 'Pinsir', n: 40 }, { sp: 'Gyarados', n: 310 }, { sp: 'Ditto', n: 0 }, { sp: 'Abra' }, null, { n: 5 }]);
  assert.deepEqual(shinyBrokeRows(brokes), [{ species: 'Gyarados', balls: 310 }, { species: 'Pinsir', balls: 40 }]);
  assert.deepEqual(shinyBrokeRows(shinyBrokesFromState({ Pinsir: 4, Mew: { n: 2 } })), [{ species: 'Pinsir', balls: 4 }, { species: 'Mew', balls: 2 }]);
});

test('sem dados do jogo é diferente de nenhuma bola gasta', () => {
  assert.equal(shinyBrokeRows(null), null);
  assert.deepEqual(shinyBrokeRows(shinyBrokesFromState(undefined)), []);
});

test('brokes acompanham o jogo ao vivo: bola nova soma, captura zera, espécie nova entra', () => {
  const brokes = shinyBrokesFromState([{ sp: 'Pinsir', n: 40 }, { sp: 'Gyarados', n: 310 }]);
  assert.equal(applyKeyedDelta(brokes, { u: [{ sp: 'Pinsir', n: 41 }], a: [{ sp: 'Lugia', n: 1 }] }, 'sp').changed, true);
  assert.deepEqual(shinyBrokeRows(brokes).map((row) => `${row.species} ${row.balls}`), ['Gyarados 310', 'Pinsir 41', 'Lugia 1']);
  applyKeyedDelta(brokes, { u: [{ sp: 'Gyarados', n: 0 }], r: ['Lugia'] }, 'sp');
  assert.deepEqual(shinyBrokeRows(brokes).map((row) => row.species), ['Pinsir']);
  assert.equal(applyKeyedDelta(null, { u: [{ sp: 'Pinsir', n: 1 }] }, 'sp').changed, false);
});

test('launcher lê os brokes shiny do estado completo e dos quadros, e zera ao trocar de personagem', () => {
  assert.match(main, /prog\.ballsSinceCaptureShiny\)/);
  assert.match(main, /shinyBrokesFromState\(game\.ballsSinceCaptureShiny\)/);
  assert.match(main, /applyKeyedDelta\(g\._shinyBrokes, gameDelta\.bcs, 'sp'\)/);
  assert.match(main, /function resetCharacterState\(g\) \{[\s\S]*?g\._shinyBrokes = null/);
  assert.match(main, /items: itemSummary\(g\), brokes: shinyBrokeRows\(g\._shinyBrokes\)/);
});

test('só existe uma sessão: nada de adicionar, fechar, reordenar ou grade', () => {
  for (const source of [main, preload, app]) assert.doesNotMatch(source, /addView|removeView|reorderViews|setGameMode|selectAccount/);
  assert.doesNotMatch(app, /Adicionar tela|Adicionar sessão|Fechar ultima|Fechar última|btn-add|btn-grid|\/4</);
  assert.doesNotMatch(main, /requestAddGame|Mais de 2 contas/);
});

test('avisos e ajustes de balls, potion e revive saíram junto com os itens antigos', () => {
  for (const source of [main, preload, app, config]) assert.doesNotMatch(source, /itemVis|itemAlert|ItemVis|ItemAlert|item-config|item-display|item-alerts/);
  assert.doesNotMatch(app, /Item baixo/);
});

test('blocos da barra lateral abrem e fecham, e o estado fica guardado', () => {
  assert.match(app, /data-drop="'\+id\+'" aria-expanded="'\+open\+'"/);
  assert.match(app, /localStorage\.setItem\('sideDrops'/);
  assert.match(app, /dropHtml\('brokes', 'Brokes em shiny', 'Buscar pelo nome'\)/);
  assert.match(app, /sprStatic\(row\.species, true\)/);
});

test('só a lista de shinys rola: card, pedras, título e busca ficam parados', () => {
  const rule = (selector) => new RegExp('\\n  ' + selector.replace(/[.#]/g, '\\$&') + '\\{([^}]*)\\}').exec(app)[1];
  assert.match(rule('#side-card'), /flex:0 0 auto/);
  assert.match(rule('#side-drops'), /display:contents/);
  assert.match(rule('.side-drop.open'), /--least:calc\([^;]*\); display:flex; flex-direction:column; flex:0 1000 auto; min-height:var\(--least\)/);
  assert.match(rule('.side-drop.open.sized'), /height:max\(var\(--h\),var\(--least\)\); flex-shrink:1;/);   // a altura escolhida é a última a ceder
  assert.match(rule('.side-drop-s'), /flex:0 0 auto/);
  assert.match(rule('.side-drop-b'), /min-height:0; overflow-y:auto; overscroll-behavior:contain/);
});

test('busca filtra os shinys pelo nome, sem ligar para maiúscula, acento ou pontuação', () => {
  const source = /  const dropSearch = \{\};[\s\S]*?\n  function brokesView\(rows\)\{[\s\S]*?\n  \}\n/.exec(app)[0];
  const { dropSearch, brokesView } = new Function('sprStatic', 'fullN', 'esc', source + '; return { dropSearch, brokesView };')(() => 'x.png', String, String);
  const rows = [['Gyarados', 310], ['MrMime', 40], ['HoOh', 12], ['NidoranF', 9], ['Pidgeot', 5]].map(([species, balls]) => ({ species, balls }));
  const search = (text) => { dropSearch.brokes = text; const view = brokesView(rows); return [view.count, [...view.html.matchAll(/class="l">([^<]*)/g)].map((match) => match[1])]; };
  assert.deepEqual(search(''), ['5', ['Gyarados', 'Mr. Mime', 'Ho-Oh', 'Nidoran♀', 'Pidgeot']]);
  assert.deepEqual(search('GYA'), ['1/5', ['Gyarados']]);
  assert.deepEqual(search('mr mime'), ['1/5', ['Mr. Mime']]);
  assert.deepEqual(search('ho-oh'), ['1/5', ['Ho-Oh']]);
  assert.deepEqual(search('  pídge '), ['1/5', ['Pidgeot']]);
  assert.deepEqual(search('zzz'), ['0/5', []]);
  assert.match(brokesView(rows).html, /Nenhum shiny com esse nome/);
  assert.equal(brokesView([]).searchable, false);
  assert.match(brokesView(null).html, /Esperando os dados do jogo/);
});

test('ícone com vários desenhos mostra um só', () => {
  const source = /const PILE_STEPS = [\s\S]*?\n  function itemFrame\(img\)\{[\s\S]*?\n  \}\n/.exec(app)[0];
  const frame = new Function(`${source}; return itemFrame;`)();
  const box = (naturalWidth, naturalHeight, qty) => { const img = { naturalWidth, naturalHeight, dataset: qty == null ? {} : { qty }, style: {} }; frame(img); return img.style.objectViewBox; };
  assert.equal(box(32, 32), '');
  assert.equal(box(384, 32), 'inset(0px 352px 0px 0px)');      // Pó de Pedra: 12 quadros
  assert.equal(box(512, 64), 'inset(0px 448px 0px 0px)');      // quadros de 64 px
  assert.equal(box(64, 128, 1), 'inset(0px 32px 96px 0px)');   // pilha de 1
  assert.equal(box(64, 128, 4), 'inset(32px 0px 64px 32px)');
  assert.equal(box(64, 128, 999), 'inset(96px 0px 0px 32px)'); // maior pilha
  assert.equal(box(28, 21), '');                               // desenho único fora do padrão
  assert.equal((app.match(/onload="itemFrame\(this\)"/g) || []).length, 2);
});

test('altura dos blocos: arrastar a borda muda, um clique não, dois cliques voltam ao automático', () => {
  const source = /  let sideHeights = \{\};[\s\S]*?const saveHeights[^\n]*\n/.exec(app)[0] + /\n  \(function\(\)\{\n    const side = document\.getElementById\('side'\); let drag[\s\S]*?\n  \}\)\(\);\n/.exec(app)[0];
  const classes = () => { const set = new Set(); return { add: (name) => set.add(name), remove: (name) => set.delete(name), has: (name) => set.has(name) }; };
  const on = {}, store = { sideHeights: '{"trades":300}' }, box = (id, height) => ({ id: 'drop-' + id, offsetHeight: height, classList: classes() });
  const brokes = box('brokes', 200), trades = box('trades', 300);
  const side = { classList: classes(), addEventListener: (name, run) => { on[name] = run; }, querySelectorAll: () => [brokes, trades].filter((root) => heights()[root.id.slice(5)]) };
  const grip = { dataset: { grip: 'brokes' }, parentElement: brokes, setPointerCapture() {} }, at = (clientY, extra) => ({ button: 0, buttons: 1, clientY, preventDefault() {}, target: { closest: () => grip }, ...extra });
  let painted = 0;
  const heights = new Function('document', 'localStorage', 'renderSidebar', source + '; return () => sideHeights;')({ getElementById: () => side }, { getItem: (key) => store[key], setItem: (key, value) => { store[key] = value; } }, () => painted++);
  assert.deepEqual(heights(), { trades: 300 });
  on.pointerdown(at(500)); on.pointermove(at(501)); on.pointerup(at(501));
  assert.deepEqual([heights(), painted], [{ trades: 300 }, 0]);
  on.pointerdown(at(500, { button: 2 })); on.pointermove(at(560));
  assert.equal(painted, 0);   // só o botão esquerdo
  on.pointerdown(at(500)); on.pointermove(at(560));
  assert.deepEqual([heights().brokes, brokes.classList.has('moving'), side.classList.has('sizing'), store.sideHeights], [260, true, true, '{"trades":300}']);
  brokes.offsetHeight = 250; trades.offsetHeight = 240;   // só coube isso: é o que fica guardado
  on.pointerup(at(560)); on.pointermove(at(900));
  assert.deepEqual([JSON.parse(store.sideHeights), heights(), brokes.classList.has('moving'), side.classList.has('sizing')], [{ trades: 240, brokes: 250 }, { trades: 240, brokes: 250 }, false, false]);
  on.pointerdown(at(500)); on.pointermove(at(520)); on.pointermove(at(900, { buttons: 0 })); on.pointermove(at(950));
  assert.equal(heights().brokes, 250);   // soltou fora da janela
  on.dblclick(at(500));
  assert.deepEqual([JSON.parse(store.sideHeights), heights()], [{ trades: 240 }, { trades: 240 }]);
  for (const id of ['data-grip="', "classList.toggle('sized', height > 0)"]) assert.ok(app.includes(id), id);
});
