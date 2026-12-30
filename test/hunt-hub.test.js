'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const HuntMetrics = require('../hunt-metrics');

const html = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');
const start = html.indexOf('  function numVal(v)');
const end = html.indexOf('  function openHuntLog(sp)', start);
assert.ok(start >= 0 && end > start, 'bloco do hub não encontrado em app.html');

const renderers = new Function(
  'window', 'fmtInt', 'fmtDur', 'sprStatic', 'esc', 'sprItem',
  `${html.slice(start, end)}; return { capture:huntHubHTML, records:huntPerformanceHTML, adjust:updatePerformanceBuffValue };`,
)(
  { HuntMetrics },
  (value) => value == null ? '—' : Number(value).toLocaleString('pt-BR'),
  (ms) => `${Math.floor(Number(ms || 0) / 60000)}m`,
  (name, shiny) => `/pokemon/${shiny ? 'shiny/' : ''}${name}.png`,
  (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]),
  (name) => `/items/${name}.png`,
);
const renderHub = renderers.capture;

test('hub usa somente o histórico observado pelo launcher', () => {
  const output = renderHub('Abra', {
    ms: 3600000,
    kills: 800,
    caught: 10,
    shinies: 12,
    shinyCaught: 3,
    broke: { brokeAvg: 7, brokeMax: 15, brokeMin: 3, streak: 4, rows: [{ name: 'Conta', brokeAvg: 7, brokeMax: 15, brokeMin: 3, streak: 4 }] },
    thrownA: 100,
    thrownB: 700,
    caughtA: 2,
    caughtB: 8,
    sequences: {
      capture: { current:317, record:412, currentName:'Conta', recordName:'Conta' },
      shiny: { current:23, record:96, currentName:'Conta', recordName:'Conta' },
    },
    bestiary: { kills: 46000, caught: 0, shinyKills: 9999 },
  }, false);
  assert.match(output, /encontros vistos/);
  assert.match(output, /hl-story-hero hl-shiny/);         // shiny conduz a narrativa
  assert.match(output, /Você capturou <b>3 shinies/);
  assert.match(output, /1 <span>em<\/span> 4/);          // 12 aparições shiny / 3 capturas shiny
  assert.match(output, /Broke/);
  assert.match(output, /Médio/);
  assert.match(output, /class="hl-i"/);                   // explicação virou tooltip
  assert.match(output, /1 a cada 67 encontros/);          // 800 encontros / 12 shinies
  assert.match(output, /1 a cada 80 tentativas/);         // 800 encontros / 10 capturas
  assert.match(output, /<span class="value">1\/80<\/span>/);
  assert.match(output, /<span class="value">1\/67<\/span>/);
  assert.match(output, /77% do seu recorde de 412/);
  assert.match(output, /24% do seu recorde de 96/);
  assert.match(output, /Como você está indo/);
  assert.match(output, /<span class="value">1\/4<\/span>/);              // 12 aparições / 3 capturas shiny
  assert.match(output, /<span class="value">1\/50<\/span>/);             // 100 Poké Balls / 2 capturas
  assert.doesNotMatch(output, /comunidade/i);
  assert.doesNotMatch(output, /hl-story-delta/);
  assert.doesNotMatch(output, /derrotado/i);              // unidade antiga não volta
  assert.doesNotMatch(output, /Bolas por hora|Bolas por captura|Bolas por derrotado/);   // linhas duplicadas
  assert.doesNotMatch(output, /class="hl-ball/);          // taxas por bola ficam na comparação única
  assert.doesNotMatch(output, /Histórico do jogo|46\.000|9\.999|bestiário/i);
});

test('hub não transforma ausência de denominador em taxa zero', () => {
  const output = renderHub('MrMime', { kills: 100, caught: 0, thrownA: 100 }, false);
  assert.match(output, /nenhum em 100 tentativas/);   // sem captura ainda: diz isso, não "1 a cada 0"
  assert.doesNotMatch(output, /1 a cada 0 /);
});

test('hub omite ritmo por hora em amostra curta', () => {
  const output = renderHub('MrMime', {
    ms: 60000,
    kills: 10,
  }, false);
  assert.match(output, /ritmo: amostra curta/);
});

test('sequência acima do máximo aparece como novo recorde antes de reiniciar', () => {
  const output = renderHub('Vulpix', {
    kills:500, caught:5,
    sequences: {
      capture:{ current:420, record:412, currentName:'Ash' },
      shiny:{ current:96, record:96, currentName:'Ash' },
    },
  }, false);
  assert.match(output, /class="hl-now record"/);
  assert.match(output, /Novo recorde · 8 acima do anterior de 412/);
  assert.match(output, /100% · recorde de 96 igualado/);
  assert.match(output, /Reinicia ao capturar/);
});

test('espécie sem histórico explica como começar', () => {
  const output = renderHub('MrMime', null, false);
  assert.match(output, /Ainda não há histórico/);
  assert.doesNotMatch(output, /comunidade/i);
});

test('hunt mista explica por que não há atribuição por espécie', () => {
  const output = renderHub('MrMime', { mixedNow: 1 }, false);
  assert.match(output, /hunt mista/);
  assert.match(output, /não atribui os totais globais/);
});

test('aba de recordes mostra máximos independentes com Pokémon, nível e sprites', () => {
  const output = renderers.records('Abra', { records: {
    xpPerHour: { xpPerHour: 123456, mobsPerHour: 321, kills: 80, ms: 600000, savedAt: 1787500000000, trainerName:'Marcos', pokemon: { species:'Alakazam', level:42, shiny:true }, xpBuffs:{ vip:0.2, xpPotion:0.5, task:0.02 } },
    mobsPerHour: { xpPerHour: 100000, mobsPerHour: 456, kills: 90, ms: 900000, savedAt: 1787500300000, trainerName:'Misty', pokemon: { species:'Gengar', level:37, shiny:false } },
    kills: { xpPerHour: 110000, mobsPerHour: 400, kills: 999, ms: 7200000, savedAt: 1787500600000, pokemon: { species:'Dragonite', level:55, shiny:false } },
  } }, false, false);
  assert.match(output, /Recordes da hunt/);
  assert.match(output, /Melhor XP\/h/);
  assert.match(output, /Melhor mobs\/h/);
  assert.doesNotMatch(output, /Mais abates/);
  assert.match(output, /Alakazam/);
  assert.match(output, /Nível 42/);
  assert.match(output, /\/pokemon\/shiny\/Alakazam\.png/);
  assert.match(output, /10 minutos/);
  assert.match(output, /cada 5 minutos/);
  assert.match(output, /data-hp-buff="vip"[^>]*>VIP \+20%/);
  assert.match(output, /data-hp-buff="xpPotion"[^>]*>Poção \+50%/);
  assert.match(output, /data-hp-buff="task"[^>]*>Task \+2%/);
  assert.match(output, /data-hp-raw-xp="123456"/);
  assert.match(output, /Marcos/);
  assert.doesNotMatch(output, /comunidade|Top 3/i);
  assert.match(output, /Gengar/);
  assert.match(output, /VIP \+20%/);
  assert.equal((output.match(/data-hp-buff="xpPotion"/g) || []).length, 1);
  assert.doesNotMatch(output, /Tela 2/);
});

test('recorde de XP pode remover VIP e poção sem alterar o valor bruto salvo', () => {
  const outputNodes = [{ textContent:'' }, { textContent:'' }];
  const buffs = {
    dataset:{ hpRawXp:'1080' },
    querySelectorAll:() => [
      { dataset:{ hpBuffRate:'0.2' } },
      { dataset:{ hpBuffRate:'0.5' } },
    ],
  };
  const card = {
    querySelector:(selector) => selector === '.hp-buffs' ? buffs : null,
    querySelectorAll:() => outputNodes,
  };
  renderers.adjust({ closest:() => card });
  assert.deepEqual(outputNodes.map((node) => node.textContent), ['600', '600']);
  assert.equal(buffs.dataset.hpRawXp, '1080');
});
