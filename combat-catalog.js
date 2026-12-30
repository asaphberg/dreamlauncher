'use strict';

// Tabela de tipos e efetividade que acompanha o app. Nada é baixado da internet.
const TYPE_CODE_RE = /^[a-z][a-z0-9_]{1,31}$/;
const SPECIES_RE = /^[A-Z][A-Za-z0-9]{0,31}$/;
const RELATIONS = new Set(['super_effective', 'neutral', 'resisted', 'immune']);

function fail(detail) { throw new Error('Tabela de tipos inválida: ' + detail); }

function parseCombatCatalog(value) {
  const source = value && typeof value === 'object' ? value : {};
  for (const key of ['types', 'pokemon', 'species_types', 'matchups']) {
    if (!Array.isArray(source[key]) || !source[key].length) fail(key);
  }

  const types = {};
  for (const row of source.types) {
    if (!row || !TYPE_CODE_RE.test(row.code) || !row.name_pt || types[row.code]) fail('tipo ' + (row && row.code));
    types[row.code] = { code:row.code, namePt:row.name_pt, sortOrder:row.sort_order };
  }

  const pokemon = {};
  for (const row of source.pokemon) {
    if (!row || !SPECIES_RE.test(row.species) || !types[row.attack_type_code] || pokemon[row.species]) fail('espécie ' + (row && row.species));
    pokemon[row.species] = { attackType:row.attack_type_code, types:[] };
  }
  for (const row of source.species_types) {
    const target = row && pokemon[row.species];
    if (!target || !types[row.type_code] || ![1, 2].includes(row.slot) || target.types[row.slot - 1]) fail('tipo de ' + (row && row.species));
    target.types[row.slot - 1] = row.type_code;
  }
  for (const [species, row] of Object.entries(pokemon)) {
    if (!row.types.length || row.types.some((type) => !type)) fail('tipos de ' + species);
  }

  const seen = new Set();
  const matchups = source.matchups.map((row) => {
    const key = row && `${row.attack_type_code}:${row.defense_type_code}`;
    if (!row || !types[row.attack_type_code] || !types[row.defense_type_code] || !RELATIONS.has(row.relation) || seen.has(key)) fail('relação ' + key);
    seen.add(key);
    return { attackType:row.attack_type_code, defenseType:row.defense_type_code, relation:row.relation };
  });
  return { types, pokemon, matchups };
}

let cached = null;
function combatCatalog() {
  if (!cached) cached = parseCombatCatalog(require('./assets/pokemon-combat.json'));
  return cached;
}

module.exports = { combatCatalog, parseCombatCatalog };
