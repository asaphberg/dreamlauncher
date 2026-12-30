'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { combatCatalog, parseCombatCatalog } = require('../combat-catalog');
const { createMatchupIndex, effectivenessFor } = require('../pokemon-effectiveness');
const raw = require('../assets/pokemon-combat.json');

const root = path.join(__dirname, '..');

test('tabela embutida cobre todos os tipos, espécies e relações', () => {
  const combat = combatCatalog();
  assert.equal(Object.keys(combat.types).length, 18);
  assert.equal(Object.keys(combat.pokemon).length, 240);
  assert.equal(combat.matchups.length, 18 * 18);
  assert.deepEqual(combat.pokemon.Charizard, { attackType:'fire', types:['fire','flying'] });
});

test('tabela embutida alimenta o cálculo de dano da interface', () => {
  const combat = combatCatalog();
  const index = createMatchupIndex(combat.matchups);
  assert.equal(effectivenessFor('water', combat.pokemon.Vulpix.types, index).multiplier, 1.75);
  assert.equal(effectivenessFor('water', combat.pokemon.Bellsprout.types, index).multiplier, 0.75);
});

test('tabela corrompida é recusada em vez de mostrar dano errado', () => {
  const copy = () => JSON.parse(JSON.stringify(raw));
  const unknownType = copy(); unknownType.pokemon[0].attack_type_code = 'plasma';
  const repeated = copy(); repeated.matchups.push(repeated.matchups[0]);
  const untyped = copy(); untyped.species_types = untyped.species_types.filter((row) => row.species !== 'Abra');
  for (const broken of [unknownType, repeated, untyped, {}]) assert.throws(() => parseCombatCatalog(broken), /Tabela de tipos inválida/);
});

test('o app não fala com servidores do projeto original nem se atualiza por ele', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const files = pkg.build.files.filter((file) => /\.(js|html)$/.test(file));
  const code = files.map((file) => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  assert.doesNotMatch(code, /supabase|electron-updater|autoUpdater|marcos3777|discord\.gg/i);
  assert.equal(pkg.build.publish, null);
  assert.equal(pkg.dependencies, undefined);
  assert.match(code, /'dreamlauncher'\)/);
});
