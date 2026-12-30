'use strict';

// Números da barra lateral: pedras de refino/essence e bolas gastas em cada shiny.

const SIDEBAR_STONES = Object.freeze([
  'stone_dust', 'bottle_cap',
  'essence_stone_uncommon', 'essence_stone_rare', 'essence_stone_ultra', 'essence_stone_legendary', 'essence_stone_mythic',
]);

const amount = (value) => Math.max(0, Math.floor(Number(value) || 0));

function stoneSummary(bag, stash) {
  return SIDEBAR_STONES.map((id) => {
    const inBag = amount(bag && bag[id]), inStash = amount(stash && stash[id]);
    return { id, bag: inBag, stash: inStash, total: inBag + inStash };
  });
}

// O jogo manda uma lista de { sp: espécie, n: bolas jogadas em shiny desde a última captura shiny }.
// Guardada por espécie, no formato que applyKeyedDelta atualiza a cada quadro (chave 'sp').
function shinyBrokesFromState(value) {
  const result = {};
  if (Array.isArray(value)) {
    for (const entry of value) if (entry && typeof entry.sp === 'string' && entry.sp) result[entry.sp] = { sp: entry.sp, n: amount(entry.n) };
  } else if (value && typeof value === 'object') {
    for (const [sp, entry] of Object.entries(value)) result[sp] = { sp, n: amount(entry && typeof entry === 'object' ? entry.n : entry) };
  }
  return result;
}

// null = o jogo ainda não mandou os dados; [] = nenhuma bola gasta desde a última captura.
function shinyBrokeRows(brokes) {
  if (!brokes) return null;
  return Object.values(brokes)
    .map((entry) => ({ species: entry.sp, balls: amount(entry.n) }))
    .filter((row) => row.species && row.balls > 0)
    .sort((a, b) => b.balls - a.balls || a.species.localeCompare(b.species));
}

module.exports = { SIDEBAR_STONES, shinyBrokeRows, shinyBrokesFromState, stoneSummary };
