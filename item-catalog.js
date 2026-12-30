'use strict';

// Tipo de cada item da Bolsa, pela tabela do próprio jogo (assets/item-catalog.json).
const catalog = require('./assets/item-catalog.json');
const own = (map, key) => Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
const CODEX = new Set(catalog.codex), LOOT = new Set(catalog.loot);
const BUFF = /_charm(_|$)|^offline_rest_potion$|^guild_\w+_potion$/;
const PREFIXES = [[/^medal_/, 'medal'], [/^held_/, 'held'], [/^profession_/, 'profession'], [/^boost_stone_/, 'boostStone'], [/^spell_forge_|_fragment(_|$)/, 'boost']];

function itemType(itemId) {
  const id = String(itemId);
  if (own(catalog.evolution, id)) return 'evo';
  if (own(catalog.collector, id)) return 'collector';
  const kind = own(catalog.kinds, id);
  if (kind === 'stone' || kind === 'ball') return kind;
  if (kind === 'potion' || kind === 'revive') return 'heal';
  if (kind === 'boost') return BUFF.test(id) ? 'buff' : 'boost';
  const prefix = PREFIXES.find(([pattern]) => pattern.test(id));
  return prefix ? prefix[1] : LOOT.has(id) ? 'loot' : 'other';   // item novo do jogo cai em "outros"
}
function itemTags(itemId) { return CODEX.has(String(itemId)) ? [itemType(itemId), 'codex'] : [itemType(itemId)]; }
const speciesLabel = (species) => own(catalog.labels, species) || species;

// Evoluir um shiny gasta 1 unidade do item da forma evoluída. Mostra também se a conta já tem o shiny no nível pedido.
function evolutionFor(itemId, pokes = []) {
  const entry = own(catalog.evolution, String(itemId));
  if (!entry) return null;
  const from = entry.from.map(([species, level]) => {
    const owned = pokes.filter((mon) => mon && mon.shiny && mon.species === species)
      .sort((a, b) => Number(b.level >= level) - Number(a.level >= level) || Number(!!a.depot) - Number(!!b.depot) || (b.level || 0) - (a.level || 0));
    const best = owned[0];
    return { species: speciesLabel(species), level, have: owned.length, best: best ? best.level || 0 : null, depot: !!(best && best.depot), ready: !!best && best.level >= level };
  });
  return { to: speciesLabel(entry.to), from, ready: from.some((option) => option.ready) };
}
function collectorFor(itemId) { const species = own(catalog.collector, String(itemId)); return species ? speciesLabel(species) : null; }

module.exports = { catalog, itemType, itemTags, evolutionFor, collectorFor };
