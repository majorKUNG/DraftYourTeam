import { POSITION_GROUPS } from "./formation-positions.js";

function teamRatings(team) {
  if (!Number.isFinite(team.str)) throw new Error("Team strength is unavailable.");
  const groups = { GK: [], DEF: [], MID: [], ATT: [] };
  for (const slot of team.slots || []) {
    const group = slot.pos === "GK"
      ? "GK"
      : Object.keys(POSITION_GROUPS).find(key => POSITION_GROUPS[key].includes(slot.pos));
    if (!group) throw new Error(`Unknown formation position: ${slot.pos}`);
    const rating = slot.p ? slot.p.r : 60;
    if (!Number.isFinite(rating)) throw new Error(`Player rating is unavailable for ${slot.pos}.`);
    groups[group].push(rating);
  }
  const average = ratings => ratings.length
    ? ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length
    : team.str;
  const goalkeeper = average(groups.GK);
  const defenders = average(groups.DEF);
  const midfield = average(groups.MID);
  const attackers = average(groups.ATT);
  return {
    attack: attackers * 0.7 + midfield * 0.3,
    defence: defenders * 0.7 + goalkeeper * 0.3,
    midfield,
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function goals(mean, random) {
  const limit = Math.exp(-mean);
  let count = 0, value = 1;
  do { count++; value *= random(); } while (value > limit);
  return count - 1;
}

export function simulateMatch(home, away, random = Math.random) {
  const h = teamRatings(home), a = teamRatings(away);
  const homeStrength = (h.attack - 50) * 0.036 + (50 - a.defence) * 0.036 + // Strength contribution from attack and defence
    (h.midfield - a.midfield) * 0.006 + 0.08; // Overall home strength including midfield contribution and home advantage
  const awayStrength = (a.attack - 50) * 0.036 + (50 - h.defence) * 0.036 + // Strength contribution from attack and defence
    (a.midfield - h.midfield) * 0.006 - 0.08; // Overall away strength including midfield contribution and away disadvantage
  const homeXG = clamp(1.25 * Math.exp(clamp(homeStrength, -0.8, 0.8)), 0.2, 3.5); // Expected goals for home team
  const awayXG = clamp(1.25 * Math.exp(clamp(awayStrength, -0.8, 0.8)), 0.2, 3.5); // Expected goals for away team
  return {
    home, away,
    homeGoals: goals(homeXG, random),
    awayGoals: goals(awayXG, random),
    homeXG, awayXG,
  };
}
