'use strict';

const HUNT_PERFORMANCE_V = 5;
const HUNT_PERFORMANCE_FIRST_MS = 10 * 60 * 1000;
const HUNT_PERFORMANCE_INTERVAL_MS = 5 * 60 * 1000;
const METRICS = ['xpPerHour', 'mobsPerHour'];
const XP_BUFF_RATES = Object.freeze({ vip: 0.20, xpPotion: 0.50 });
const XP_RUNE_RATES = Object.freeze({ 1: 0.02, 2: 0.04, 3: 0.08 });
const XP_BUFF_KEYS = Object.freeze(['vip', 'xpPotion', 'task', 'rune']);

function safeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function normalizePokemon(value) {
  if (!value || typeof value !== 'object' || typeof value.species !== 'string' || !value.species) return null;
  const level = safeNumber(value.level);
  return {
    species: value.species.slice(0, 40),
    level: level == null ? null : Math.round(level),
    shiny: value.shiny === true,
  };
}

function normalizeTrainerName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name && name.length <= 40 && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

function createPerformanceBaseline(value, now = Date.now()) {
  const source = value && typeof value === 'object' ? value : {};
  const startedAt = safeNumber(now);
  return {
    startedAt: startedAt == null ? Date.now() : startedAt,
    xp: safeNumber(source.xp) || 0,
    kills: safeNumber(source.kills),
  };
}

function performanceDelta(baseline, value, now = Date.now()) {
  if (!baseline || typeof baseline !== 'object') return null;
  const source = value && typeof value === 'object' ? value : {};
  const startedAt = safeNumber(baseline.startedAt);
  const baseXp = safeNumber(baseline.xp);
  const currentXp = safeNumber(source.xp);
  const baseKills = safeNumber(baseline.kills);
  const currentKills = safeNumber(source.kills);
  if (startedAt == null || baseXp == null || currentXp == null) return null;
  return {
    ms: Math.max(0, Number(now) - startedAt),
    xpGained: Math.max(0, currentXp - baseXp),
    kills: baseKills == null || currentKills == null ? 0 : Math.max(0, currentKills - baseKills),
  };
}

function normalizeXpBuffs(value) {
  const source = value && typeof value === 'object' ? value : {};
  const buffs = {};
  for (const key of XP_BUFF_KEYS) {
    const rate = safeNumber(source[key]);
    if (rate != null && rate > 0 && rate <= 5) buffs[key] = rate;
  }
  return buffs;
}

function xpRuneBonusRate(species, runeAssign, runeStages) {
  if (typeof species !== 'string' || !species) return 0;
  const assignments = runeAssign && typeof runeAssign === 'object' && !Array.isArray(runeAssign) ? runeAssign : {};
  const stages = runeStages && typeof runeStages === 'object' && !Array.isArray(runeStages) ? runeStages : {};
  const assignedSpecies = Object.keys(assignments).find((name) => name.toLowerCase() === species.toLowerCase());
  if (!assignedSpecies || String(assignments[assignedSpecies]).toLowerCase() !== 'xp') return 0;
  const stage = Math.floor(Number(stages.xp));
  return XP_RUNE_RATES[stage] || 0;
}

function activeXpBuffs(value, now = Date.now()) {
  const source = value && typeof value === 'object' ? value : {};
  const at = Number(now);
  const premiumUntilMs = Number(source.premiumUntilMs);
  const xpBoostEndsAtMs = Number(source.xpBoostEndsAtMs);
  const buffs = {};
  if (source.premiumActive === true && (!Number.isFinite(premiumUntilMs) || premiumUntilMs <= 0 || premiumUntilMs > at)) {
    buffs.vip = XP_BUFF_RATES.vip;
  }
  if (Number.isFinite(xpBoostEndsAtMs) && xpBoostEndsAtMs > at) buffs.xpPotion = XP_BUFF_RATES.xpPotion;
  const completedTaskTypes = Math.floor(Number(source.completedTaskTypes));
  if (Number.isFinite(completedTaskTypes) && completedTaskTypes > 0) buffs.task = Math.min(100, completedTaskTypes) / 100;
  const runeBonusRate = Number(source.runeBonusRate);
  if (Number.isFinite(runeBonusRate) && runeBonusRate > 0 && runeBonusRate <= 5) buffs.rune = runeBonusRate;
  return buffs;
}

function normalizeRecord(value, metric) {
  if (!value || typeof value !== 'object') return null;
  const primary = safeNumber(value[metric]);
  if (primary == null || primary <= 0) return null;
  return {
    xpPerHour: safeNumber(value.xpPerHour),
    mobsPerHour: safeNumber(value.mobsPerHour),
    kills: safeNumber(value.kills),
    ms: safeNumber(value.ms),
    xpGained: safeNumber(value.xpGained),
    xpElapsedMs: safeNumber(value.xpElapsedMs),
    savedAt: safeNumber(value.savedAt),
    trainerName: normalizeTrainerName(value.trainerName),
    pokemon: normalizePokemon(value.pokemon),
    xpBuffs: normalizeXpBuffs(value.xpBuffs),
  };
}

function normalizeHuntPerformance(value) {
  const validVersion = value && (value.v === 1 || value.v === 2 || value.v === 3 || value.v === 4 || value.v === HUNT_PERFORMANCE_V);
  const source = validVersion && value.data && typeof value.data === 'object' ? value.data : {};
  const data = {};
  for (const [species, entry] of Object.entries(source)) {
    if (!/^[A-Za-z0-9]{1,40}$/.test(species) || !entry || typeof entry !== 'object') continue;
    const next = {};
    for (const metric of METRICS) {
      const record = normalizeRecord(entry[metric], metric);
      if (record) next[metric] = record;
    }
    if (Object.keys(next).length) data[species] = next;
  }
  return { v: HUNT_PERFORMANCE_V, data };
}

function performanceCandidate(sample) {
  const source = sample && typeof sample === 'object' ? sample : {};
  return {
    xpPerHour: safeNumber(source.xpPerHour),
    mobsPerHour: safeNumber(source.mobsPerHour),
    kills: safeNumber(source.kills),
    ms: safeNumber(source.ms),
    xpGained: safeNumber(source.xpGained),
    xpElapsedMs: safeNumber(source.xpElapsedMs),
    savedAt: safeNumber(source.savedAt) || Date.now(),
    trainerName: normalizeTrainerName(source.trainerName),
    pokemon: normalizePokemon(source.pokemon),
    xpBuffs: normalizeXpBuffs(source.xpBuffs),
  };
}

function updatePerformanceRecords(store, species, sample) {
  if (!store || store.v !== HUNT_PERFORMANCE_V || !store.data || typeof store.data !== 'object') return { changed:false, metrics:[] };
  const key = typeof species === 'string' && /^[A-Za-z0-9]{1,40}$/.test(species) ? species : null;
  if (!key) return { changed:false, metrics:[] };
  const candidate = performanceCandidate(sample);
  const entry = store.data[key] || (store.data[key] = {});
  const changed = [];
  for (const metric of METRICS) {
    const value = candidate[metric];
    const previous = entry[metric] && safeNumber(entry[metric][metric]);
    if (value != null && value > 0 && (previous == null || value > previous)) {
      entry[metric] = Object.assign({}, candidate);
      changed.push(metric);
    }
  }
  if (!Object.keys(entry).length) delete store.data[key];
  return { changed:changed.length > 0, metrics:changed };
}

module.exports = {
  HUNT_PERFORMANCE_FIRST_MS,
  HUNT_PERFORMANCE_INTERVAL_MS,
  HUNT_PERFORMANCE_V,
  XP_BUFF_RATES,
  XP_RUNE_RATES,
  activeXpBuffs,
  createPerformanceBaseline,
  normalizeHuntPerformance,
  normalizeTrainerName,
  normalizeXpBuffs,
  performanceDelta,
  updatePerformanceRecords,
  xpRuneBonusRate,
};
