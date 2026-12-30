'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildPokemonCatalog, buildPokemonHub, pokemonLoot, pokemonTasks } = require('../pokemon-hub');

test('hub relaciona task, loot, captura e recordes pela espécie canônica', () => {
  const huntLog = {
    MrMime: {
      kills: 800, caught: 8, shinies: 4, shinyCaught: 1, thrownA: 20, thrownB: 100,
      captureDryBalls: 17, dryBalls: 30, dryKills: 40,
      accounts: { account: { seen:4, caught:1, streak:0, brokeMax:4, brokeMin:4, brokeTotal:4, brokeCount:1 } },
    },
  };
  const huntPerformance = { data: { MrMime: {
    xpPerHour: { xpPerHour:123456, pokemon:{ species:'Alakazam', level:80, shiny:false } },
  } } };
  const hub = buildPokemonHub('MrMime', {
    huntLog,
    huntPerformance,
    itemSources:{ psychic_vest:['MrMime'], fairy_dust:['Clefable'] },
  });

  assert.equal(hub.taskLevel, 70);
  assert.equal(hub.tasks[0].trackLabel, 'Fada');
  assert.deepEqual(hub.loot, ['psychic_vest']);
  assert.equal(hub.capture.local.captureDryBalls, 17);
  assert.equal(hub.capture.local.shinyBroke.brokeAvg, 4);
  assert.equal(hub.performance.local.xpPerHour.xpPerHour, 123456);
});

test('catálogo mostra o recorde pessoal sem os bônus e deixa vazio o que não foi medido', () => {
  const rows = buildPokemonCatalog({
    huntPerformance:{ data:{ Abra:{ xpPerHour:{ xpPerHour:180000, xpBuffs:{ vip:0.2, xpPotion:0.5 } } } } },
  });
  const abra = rows.find((row) => row.species === 'Abra');
  const geodude = rows.find((row) => row.species === 'Geodude');
  assert.equal(abra.bestXpPerHour, 100000);
  assert.equal(abra.bestMobsPerHour, null);
  assert.equal(geodude.bestXpPerHour, null);
});

test('aliases de task e fontes de loot convergem para o nome da Pokédex', () => {
  assert.equal(pokemonTasks('Farfetchd')[0].trackLabel, 'Voador');
  assert.deepEqual(pokemonLoot('Farfetchd', { leek:["Farfetch'd"] }), ['leek']);
});

test('PokéData prioriza espécies informadas e expõe o hub persistente', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(app, /class="dex-mini xp"[\s\S]*?>XP\/h</);
  assert.match(app, /XP\/h base: não considera VIP, Poção, Tasks nem Runa/);
  assert.doesNotMatch(app, /dex-tag caught/);
  assert.doesNotMatch(app, /row\.lootCount[\s\S]{0,120}drops/);
  assert.match(app, /Broke normal/);
  assert.match(app, /Broke shiny <b>/);
  assert.match(app, /brokeAvg != null \? huntDec\(brokeAvg,1\) : '--'/);
  assert.match(app, /média de shinies até capturar/);
  assert.doesNotMatch(app, /aparece ≈ 1\//);
  assert.match(app, />PokéData</);
  assert.match(app, /function dexHasInfo\(row\)/);
  assert.match(app, /hasInfo\?' has-info'/);
  assert.match(app, /Espécies com dados seus/);
  assert.ok(app.indexOf('id="btn-dex"') < app.indexOf('id="btn-box"'), 'PokéData deve ser a primeira ferramenta');
  assert.doesNotMatch(app, /id="dex-summary"|id="dex-missing"|>capturados<|>faltando</);
  assert.match(app, /Drops observados/);
  assert.match(app, /getPokedexHubCatalog/);
  assert.match(app, /Meu Pokémon[\s\S]*id="dex-attacker"/);
  assert.match(app, /id="dex-combat-xp"[\s\S]*Dano \+ XP\/h/);
  assert.match(app, /id="dex-group-level"[\s\S]*Separar por nível/);
  assert.match(app, /Ataca: ['"]?\+esc\(dexTypeName\(combat\.attackType\)\)/);
  assert.match(app, /DEX_COMBAT\.groupByTaskLevel/);
  assert.match(app, /DEX_COMBAT\.effectivenessFor/);
  assert.match(preload, /getPokemonHub: \(species\) => ipcRenderer\.invoke\('getPokemonHub', species\)/);
});
