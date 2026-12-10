import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { highestPartyPlacement } from "../achievement-rules.js";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const leagueCode = source.slice(source.indexOf("const pois="), source.indexOf("/* ---- Final ---- */"));

function createLeague({ teamCount = 2, reducedMotion = false } = {}) {
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    name: `Team ${index}`, you: index === 0, human: 1,
    slots: [{ p: { id: `player-${index}`, name: `Player ${index}`, pos: "ST", r: 80 } }]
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
    S, app, Math: math, goalWeights: { ST: 6 },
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
    const calls = [];
    const draftId = "00000000-0000-4000-8000-000000000001";
    const manager = { name: "Manager", you: true, human: true, P: 10, W: 6, L: 2, GF: 20, GA: 10, Pt: 20, str: 80 };
    const other = { name: "Other", P: 10, W: 4, L: 4, GF: 10, GA: 15, Pt: 14, str: 75 };
    const S = { all: [manager, other], league: { id: "league" }, form: "4-3-3", draftId };
    if (isParty) { S.partyCode = "ABC234"; S.partyRoom = { formationSpinId: draftId }; }
    const context = vm.createContext({
      S, app: { innerHTML: "" }, seasonAchievements: () => [], highestPartyPlacement, unlockAchievement: async () => {},
      recordSeasonResult: async (...args) => calls.push(args), savePartyGame: async () => {},
      esc: value => String(value), pitchHTML: () => "", $: () => ({}),
      document: { querySelectorAll: () => [] }
    });
    vm.runInContext(finishCode, context);
    await vm.runInContext('finish(() => "table")', context);
    assert.deepEqual(calls, [[isParty ? "party" : "solo", draftId, 6, true, isParty ? false : undefined]]);
  }
});
