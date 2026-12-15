import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { highestPartyPlacement } from "../achievement-rules.js";
import { slotsFor } from "../formation-positions.js";
import { createPartySimulationRandom } from "../party-simulation-random.js";
import { simulateMatch } from "../score-simulation.js";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const leagueCode = source.slice(source.indexOf("function rating(t)"), source.indexOf("/* ---- Final ---- */"));

function createLeague({ teamCount = 2, reducedMotion = false } = {}) {
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    name: `Team ${index}`, you: index === 0, human: 1,
    slots: [{ pos: "ST", p: { id: `player-${index}`, name: `Player ${index}`, pos: "ST", r: 80 } }]
  }));
  const sleeps = [], animations = [], matchInputs = [];
  let rows = [], popup = null, html = "";
  const app = {
    set innerHTML(value) {
      html = value;
      rows = [...value.matchAll(/<tr data-team-index="(\d+)"/g)].map((match, index) => ({
        dataset: { teamIndex: match[1] },
        getBoundingClientRect: () => ({ top: index * 30 }),
        animate: (frames, options) => animations.push({ team: match[1], frames, options })
      }));
    },
    get innerHTML() { return html; },
    querySelectorAll: () => rows,
    querySelector: selector => selector === "h2" ? { textContent: "" } : null,
    appendChild: element => { popup = element; }
  };
  let values = [0.1, 0.1, 0.5, 0.5, 0.1, 0.1];
  if (teamCount === 3) values = Array(30).fill(0.1);
  const math = Object.create(Math);
  math.random = () => values.shift() ?? 0.1;
  const S = { league: { id: "league", clubs: teams.map(team => ({ name: team.name })) }, teams, form: "test" };
  const context = vm.createContext({
    S, app, Math: math, goalWeights: { ST: 6 }, simulateMatch,
    sleep: ms => new Promise(resolve => sleeps.push({ ms, resolve })),
    unlockAchievement: async () => {},
    matchAchievements: input => { matchInputs.push(input); return { winStreak: 0, achievements: [] }; },
    matchMedia: () => ({ matches: reducedMotion }),
    teamLabelHTML: team => team.name,
    esc: value => String(value),
    document: {
      createElement: () => ({
        className: "",
        innerHTML: "",
        querySelector: selector => selector === ".goal-events"
          ? { innerHTML: "", appendChild: () => {} }
          : { textContent: "", offsetWidth: 0, classList: { add() {}, remove() {} } },
        remove() { popup = null; }
      })
    }
  });
  vm.runInContext(leagueCode, context);
  return { context, teams, sleeps, animations, matchInputs, app, popup: () => popup };
}

test("shared match simulation preserves home advantage with equal ratings", () => {
  const team = { str: 60 };
  const game = simulateMatch(team, team, () => 0.5);
  assert.equal(game.homeGoals, 1);
  assert.equal(game.awayGoals, 1);
  assert.ok(Math.abs(game.homeXG - 1.25 * Math.exp(0.08)) < 1e-12);
  assert.ok(Math.abs(game.awayXG - 1.25 * Math.exp(-0.08)) < 1e-12);
});

function ratedTeam(ratings, formation = "4-3-3") {
  const slots = slotsFor(formation).map(slot => ({
    ...slot, p: { r: ratings[slot.pos] ?? 70 },
  }));
  return { str: slots.reduce((sum, slot) => sum + slot.p.r, 0) / slots.length, slots };
}

function uniformTeam(rating, formation = "4-3-3") {
  return ratedTeam(Object.fromEntries(slotsFor(formation).map(slot => [slot.pos, rating])), formation);
}

test("attacking, midfield, defensive and goalkeeper ratings affect the appropriate expected goals", () => {
  const base = ratedTeam({});
  const match = (home, away) => simulateMatch(home, away, () => 0.1);
  const normal = match(base, base);
  const strongerAttack = match(ratedTeam({ LW: 90, ST: 90, RW: 90 }), base);
  const strongerMidfield = match(ratedTeam({ CM: 90, CDM: 90 }), base);
  const strongerDefence = match(base, ratedTeam({ LB: 90, CB: 90, RB: 90 }));
  const strongerKeeper = match(base, ratedTeam({ GK: 90 }));
  assert.ok(strongerAttack.homeXG > normal.homeXG);
  assert.equal(strongerAttack.awayXG, normal.awayXG);
  assert.ok(strongerMidfield.homeXG > normal.homeXG);
  assert.ok(strongerMidfield.awayXG < normal.awayXG);
  assert.ok(strongerDefence.homeXG < normal.homeXG);
  assert.ok(strongerKeeper.homeXG < normal.homeXG);
});

test("slot positions, penalties and empty slots use effective starting-XI ratings", () => {
  const base = ratedTeam({});
  const outOfPosition = ratedTeam({});
  const attacker = outOfPosition.slots.find(slot => slot.pos === "ST");
  attacker.p = { r: 60, overallRating: 70, position: "CB" };
  const empty = ratedTeam({});
  empty.slots.find(slot => slot.pos === "ST").p = null;
  const normal = simulateMatch(base, base, () => 0.1);
  const penalized = simulateMatch(outOfPosition, base, () => 0.1);
  const unfilled = simulateMatch(empty, base, () => 0.1);
  assert.ok(penalized.homeXG < normal.homeXG);
  assert.equal(penalized.homeXG, unfilled.homeXG);
  assert.throws(() => simulateMatch({ str: 70, slots: [{ pos: "unknown", p: null }] }, base), /Unknown formation position/);
  assert.throws(() => simulateMatch({ str: 70, slots: [{ pos: "ST", p: {} }] }, base), /Player rating is unavailable/);
});

test("absent position groups fall back to overall strength", () => {
  const partial = { str: 70, slots: [{ pos: "ST", p: { r: 70 } }] };
  const opponent = { str: 70 };
  const game = simulateMatch(partial, opponent, () => 0.1);
  const fallback = simulateMatch(opponent, opponent, () => 0.1);
  assert.equal(game.homeXG, fallback.homeXG);
  assert.equal(game.awayXG, fallback.awayXG);
});

test("seeded matches favor stronger teams while allowing draws and upsets", () => {
  const strong = ratedTeam({ LW: 85, ST: 85, RW: 85, CM: 85, CDM: 85, LB: 85, CB: 85, RB: 85, GK: 85 });
  const weak = ratedTeam({ LW: 65, ST: 65, RW: 65, CM: 65, CDM: 65, LB: 65, CB: 65, RB: 65, GK: 65 });
  const random = createPartySimulationRandom({ simulationSeed: "score-balance" });
  const outcomes = { wins: 0, draws: 0, losses: 0 };
  for (let i = 0; i < 10000; i++) {
    const game = simulateMatch(strong, weak, random);
    outcomes[game.homeGoals > game.awayGoals ? "wins" : game.homeGoals === game.awayGoals ? "draws" : "losses"]++;
  }
  assert.ok(outcomes.wins > 8000 && outcomes.wins < 8700, JSON.stringify(outcomes));
  assert.ok(outcomes.draws > 900, JSON.stringify(outcomes));
  assert.ok(outcomes.losses > 300, JSON.stringify(outcomes));
});

test("a ten-point advantage wins more often across home and away games, with rare heavy upsets", () => {
  const stronger = uniformTeam(83.1);
  const weaker = uniformTeam(73.1);
  const random = createPartySimulationRandom({ simulationSeed: "balance-10" });
  let wins = 0, losses = 0, heavyUpsets = 0, goals = 0;
  for (let i = 0; i < 40000; i++) {
    const strongAtHome = i % 2 === 0;
    const game = simulateMatch(strongAtHome ? stronger : weaker, strongAtHome ? weaker : stronger, random);
    const strongGoals = strongAtHome ? game.homeGoals : game.awayGoals;
    const weakGoals = strongAtHome ? game.awayGoals : game.homeGoals;
    if (strongGoals > weakGoals) wins++;
    if (strongGoals < weakGoals) losses++;
    if (weakGoals - strongGoals >= 4) heavyUpsets++;
    goals += strongGoals + weakGoals;
  }
  assert.ok(wins / 40000 > 0.615 && wins / 40000 < 0.64, `stronger wins: ${wins}`);
  assert.ok(losses / 40000 > 0.14 && losses / 40000 < 0.17, `upsets: ${losses}`);
  assert.ok(heavyUpsets > 0 && heavyUpsets / 40000 < 0.003, `heavy upsets: ${heavyUpsets}`);
  assert.ok(goals / 40000 > 2.5 && goals / 40000 < 3, `goals: ${goals}`);
});

test("two-legged qualifying favors stronger lineups without eliminating upsets", () => {
  const stronger = uniformTeam(80, "4-3-3");
  for (const [difference, min, max] of [[0, 0.48, 0.52], [5, 0.65, 0.70], [10, 0.80, 0.85], [20, 0.94, 0.98]]) {
    const weaker = uniformTeam(80 - difference, "4-4-2");
    const random = createPartySimulationRandom({ simulationSeed: `qualifier-regression-${difference}` });
    let advanced = 0;
    for (let i = 0; i < 20000; i++) {
      const first = simulateMatch(stronger, weaker, random);
      const second = simulateMatch(weaker, stronger, random);
      const goalsFor = first.homeGoals + second.awayGoals;
      const goalsAgainst = first.awayGoals + second.homeGoals;
      if (goalsFor > goalsAgainst || (goalsFor === goalsAgainst && random() < 0.5)) advanced++;
    }
    const rate = advanced / 20000;
    assert.ok(rate >= min && rate <= max, `${difference}-point advantage: ${rate}`);
  }
});

test("full league seasons favor stronger lineups while preserving variety", () => {
  const teams = [86, 85, 84, 82, 82, 81, 81, 80, 80, 80, 80, 80, 79, 79, 79, 78, 78, 76, 75, 74]
    .map(rating => uniformTeam(rating));
  let bestTopFour = 0, topFourChampions = 0, goals = 0;
  for (let season = 0; season < 400; season++) {
    const random = createPartySimulationRandom({ simulationSeed: `league-strength-regression-${season}` });
    const table = teams.map((team, index) => ({ index, points: 0, gf: 0, ga: 0 }));
    for (let home = 0; home < teams.length; home++) {
      for (let away = 0; away < teams.length; away++) {
        if (home === away) continue;
        const game = simulateMatch(teams[home], teams[away], random);
        const h = table[home], a = table[away];
        h.gf += game.homeGoals; h.ga += game.awayGoals;
        a.gf += game.awayGoals; a.ga += game.homeGoals;
        if (game.homeGoals > game.awayGoals) h.points += 3;
        else if (game.homeGoals < game.awayGoals) a.points += 3;
        else { h.points++; a.points++; }
        goals += game.homeGoals + game.awayGoals;
      }
    }
    const ranked = [...table].sort((a, b) => b.points - a.points ||
      (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf);
    if (ranked.findIndex(row => row.index === 0) < 4) bestTopFour++;
    if (ranked[0].index < 4) topFourChampions++;
  }
  assert.ok(bestTopFour >= 280 && bestTopFour <= 340, `best team top-four finishes: ${bestTopFour}`);
  assert.ok(topFourChampions >= 300 && topFourChampions <= 360, `top-four-rated champions: ${topFourChampions}`);
  const goalsPerMatch = goals / (400 * teams.length * (teams.length - 1));
  assert.ok(goalsPerMatch > 2.2 && goalsPerMatch < 3.1, `goals per match: ${goalsPerMatch}`);
});

test("the same party seed produces the same match scores", () => {
  const home = ratedTeam({ ST: 85 });
  const away = ratedTeam({ CB: 80 });
  const scores = () => {
    const random = createPartySimulationRandom({ simulationSeed: "shared-match" });
    return Array.from({ length: 10 }, () => simulateMatch(home, away, random));
  };
  assert.deepEqual(scores(), scores());
});

async function advance(h, delay) {
  const timer = h.sleeps.shift();
  assert.equal(timer?.ms, delay);
  timer.resolve();
  await new Promise(resolve => setImmediate(resolve));
}

test("round-robin schedules balance home and away matches for every team", () => {
  const h = createLeague();
  for (let count = 2; count <= 30; count++) {
    const days = vm.runInContext(`scheduleForTeamCount(${count})`, h.context);
    assert.equal(days.length, 2 * (count % 2 ? count : count - 1));
    const meetings = Array.from({ length: count }, () => Array(count).fill(0));
    const venues = Array.from({ length: count }, () => []);
    for (const games of days) {
      const played = new Set();
      assert.equal(games.length, Math.floor(count / 2));
      for (const [home, away] of games) {
        assert.notEqual(home, away);
        assert.ok(!played.has(home) && !played.has(away));
        played.add(home);
        played.add(away);
        meetings[home][away]++;
        venues[home].push("home");
        venues[away].push("away");
      }
    }
    for (let team = 0; team < count; team++) {
      for (let opponent = 0; opponent < count; opponent++) {
        if (team !== opponent) assert.equal(meetings[team][opponent], 1, `${count} teams: ${team} hosts ${opponent}`);
      }
      assert.equal(venues[team].filter(venue => venue === "home").length, count - 1);
      let streak = 0, previous = null;
      for (const venue of venues[team]) {
        streak = venue === previous ? streak + 1 : 1;
        previous = venue;
        assert.ok(streak <= (count % 2 ? 3 : 2), `${count} teams: ${team} has ${streak} consecutive ${venue} matches`);
      }
    }
  }
});

test("standings and other results update after the match popup, with moving rows", async () => {
  const h = createLeague();
  void vm.runInContext("league()", h.context);
  assert.ok(h.popup());
  assert.deepEqual(h.teams.map(team => team.P), [0, 0]);
  assert.doesNotMatch(h.app.innerHTML, /matchday-results/);
  await advance(h, 175);
  await advance(h, 90);
  assert.deepEqual(h.teams.map(team => team.P), [0, 0]);
  await advance(h, 700);
  assert.equal(h.popup(), null);
  assert.deepEqual(h.teams.map(team => team.P), [1, 1]);
  assert.deepEqual(h.teams.map(team => team.Pt), [0, 3]);
  assert.match(h.app.innerHTML, /matchday-results/);
  assert.deepEqual(h.animations.map(animation => animation.team), ["1", "0"]);
  assert.equal(h.animations[0].frames[0].transform, "translateY(30px)");
  assert.equal(h.animations[1].frames[0].transform, "translateY(-30px)");
  assert.deepEqual(Array.from(h.matchInputs[0].goalSides), ["against"]);
  assert.deepEqual(Array.from(h.matchInputs[0].scorerIds), []);
});

test("a bye updates the other matches without a popup and respects reduced motion", () => {
  const h = createLeague({ teamCount: 3, reducedMotion: true });
  void vm.runInContext("league()", h.context);
  assert.equal(h.popup(), null);
  assert.deepEqual(h.teams.map(team => team.P), [0, 1, 1]);
  assert.match(h.app.innerHTML, /matchday-results/);
  assert.equal(h.animations.length, 0);
  assert.equal(h.sleeps[0].ms, 1400);
});

test("completed solo and party seasons record the manager's results once", async () => {
  const finishCode = source.slice(source.indexOf("async function finish(tbl)"), source.indexOf("function partyGameTeams("));
  for (const isParty of [false, true]) {
    const calls = [], saved = [];
    const draftId = "00000000-0000-4000-8000-000000000001";
    const manager = { name: "Manager", you: true, human: true, P: 10, W: 6, D: 2, L: 2, GF: 20, GA: 10, Pt: 20, str: 80 };
    const other = { id: "club-1", name: "Other", P: 10, W: 4, D: 2, L: 4, GF: 10, GA: 15, Pt: 14, str: 75 };
    const S = { all: [manager, other], league: { id: "league" }, form: "4-3-3", draftId };
    if (isParty) { S.partyCode = "ABC234"; S.partyRoom = { formationSpinId: draftId }; }
    const context = vm.createContext({
      S, app: { innerHTML: "" }, seasonAchievements: () => [], highestPartyPlacement, unlockAchievement: async () => {},
      recordSeasonResult: async (...args) => calls.push(args), savePartyGame: async (...args) => { saved.push(args); return true; },
      esc: value => String(value), pitchHTML: () => "", $: () => ({}),
      document: { querySelectorAll: () => [] }
    });
    vm.runInContext(finishCode, context);
    await vm.runInContext('finish(() => "table")', context);
    assert.deepEqual(calls, [[isParty ? "party" : "solo", draftId, 6, true, isParty ? false : undefined]]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0][0][0].name, "Manager");
    assert.equal(saved[0][0][0].rating, 80);
    assert.equal(saved[0][0][1].clubId, "club-1");
    assert.equal(saved[0][1][0], manager);
  }
});
