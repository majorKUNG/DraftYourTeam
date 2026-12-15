import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { drawLeaguePhase, simulateChampionsLeague } from "../champions-league.js";
import { FIRST_ROUND, SECOND_ROUND, PLAY_OFF, LEAGUE_PHASE, getChampionsLeague, championsLeagueDraftClubs } from "../champions-league-data.js";
import { createPartySimulationRandom } from "../party-simulation-random.js";
import { createPartyRoomService } from "../party-room-service.js";
import { championsLeagueWinAchievement, matchAchievements } from "../achievement-rules.js";

function random(seed) {
  return createPartySimulationRandom({ simulationSeed: seed });
}

function fakeCompetition() {
  const clubs = Array.from({ length: 73 }, (_, index) => ({
    id: `club-${index}`, name: `Club ${index}`, association: `country-${index % 20}`, str: 60 + index % 30,
  }));
  return {
    clubs,
    firstRound: Array.from({ length: 14 }, (_, index) => clubs.slice(index * 2, index * 2 + 2)),
    secondRound: clubs.slice(28, 38), playOff: clubs.slice(38, 42), leaguePhase: clubs.slice(42),
  };
}

test("the approved entrants are resolved exactly once and missing clubs are reported", async () => {
  const entries = [...FIRST_ROUND.flat(), ...SECOND_ROUND, ...PLAY_OFF, ...LEAGUE_PHASE];
  const leagues = new Map();
  for (const [code, name] of entries) {
    if (!leagues.has(code)) leagues.set(code, { code: `fc27-${code}`, clubs: [] });
    leagues.get(code).clubs.push({ id: `id-${leagues.size}-${name}`, name });
  }
  const prisma = { league: { findMany: async () => [...leagues.values()] } };
  const competition = await getChampionsLeague(prisma);
  assert.equal(competition.firstRound.length, 14);
  assert.equal(competition.secondRound.length, 10);
  assert.equal(competition.playOff.length, 4);
  assert.equal(competition.leaguePhase.length, 31);
  assert.equal(new Set(competition.clubs.map(club => club.id)).size, 73);
  leagues.get(FIRST_ROUND[0][0][0]).clubs.length = 0;
  await assert.rejects(getChampionsLeague(prisma), /Champions League club unavailable/);
});

test("draft difficulties filter direct entrants without changing the competition", () => {
  const competition = fakeCompetition();
  for (const [difficulty, expected] of [
    ["all", competition.clubs], ["after-first", competition.clubs.slice(28)],
    ["after-second", competition.clubs.slice(38)], ["league-phase", competition.clubs.slice(42)],
  ]) {
    assert.deepEqual(championsLeagueDraftClubs(competition, difficulty), expected);
  }
  assert.throws(() => championsLeagueDraftClubs(competition, "invalid"), /difficulty/);
  assert.equal(competition.clubs.length, 73);
});

test("league phase provides eight distinct opponents, one home and away per pot", () => {
  const draw = drawLeaguePhase(fakeCompetition().clubs.slice(0, 36), random("fixtures"));
  const stats = new Map(draw.pots.flat().map(team => [team.id, { opponents: new Set(), home: [0,0,0,0], away: [0,0,0,0] }]));
  const potOf = team => draw.pots.findIndex(pot => pot.includes(team));
  assert.equal(draw.days.length, 8);
  for (const day of draw.days) {
    assert.equal(day.length, 18);
    const played = new Set();
    for (const [home, away] of day) {
      assert.ok(!played.has(home.id) && !played.has(away.id));
      played.add(home.id); played.add(away.id);
      stats.get(home.id).opponents.add(away.id);
      stats.get(away.id).opponents.add(home.id);
      stats.get(home.id).home[potOf(away)]++;
      stats.get(away.id).away[potOf(home)]++;
    }
  }
  for (const stat of stats.values()) {
    assert.equal(stat.opponents.size, 8);
    assert.deepEqual(stat.home, [1,1,1,1]);
    assert.deepEqual(stat.away, [1,1,1,1]);
  }
  assert.equal(draw.associationRestrictionsRelaxed, false);
  for (const [home, away] of draw.days.flat()) assert.notEqual(home.association, away.association);
});

test("the draw reports when association restrictions cannot be satisfied", () => {
  const clubs = fakeCompetition().clubs.slice(0, 36).map(club => ({ ...club, association: "one-country" }));
  assert.equal(drawLeaguePhase(clubs, random("impossible")).associationRestrictionsRelaxed, true);
});

test("qualifiers, league phase and seeded knockout rounds produce one champion consistently", () => {
  const competition = fakeCompetition();
  const managers = [{ name: "One", country: "Sweden", managerId: "one", str: 85, slots: [] }, { name: "Two", country: "England", managerId: "two", str: 82, slots: [] }];
  const a = simulateChampionsLeague(competition, managers, random("shared"));
  const b = simulateChampionsLeague(competition, managers, random("shared"));
  assert.deepEqual(a, b);
  assert.equal(a.assignments.length, 2);
  assert.equal(a.assignments[0].country, "Sweden");
  assert.notEqual(a.assignments[0].id, a.assignments[1].id);
  assert.ok(a.assignments.every(team => competition.firstRound.flat().some(club => club.id === team.id)));
  assert.equal(a.leagueTable.length, 36);
  assert.ok(a.leagueTable.every(row => row.played === 8));
  assert.equal(a.eliminated.length, 72);
  assert.equal(new Set([a.champion.id, ...a.eliminated.map(team => team.id)]).size, 73);
  assert.equal(a.allMatches.length, 263);
  assert.deepEqual(a.screens.flatMap(screen => screen.matches), a.allMatches);
  assert.equal(a.screens.filter(screen => screen.phase === "qualifier").length, 8);
  assert.equal(a.screens.filter(screen => screen.phase === "league").length, 8);
  assert.ok(a.screens.filter(screen => screen.phase === "knockout").every(screen => !screen.table));
  assert.equal(a.screens.at(-1).phase, "knockout");
  for (let i = 0; i < a.screens.length; i++) {
    const second = a.screens[i];
    if (!second.title.endsWith("second leg")) continue;
    const first = a.screens[i - 1];
    for (const game of second.matches) {
      const leg = first.matches.find(item => item.home.id === game.away.id && item.away.id === game.home.id);
      assert.deepEqual(game.aggregate, { home: leg.awayGoals + game.homeGoals, away: leg.homeGoals + game.awayGoals });
      if (game.aggregate.home !== game.aggregate.away) {
        assert.equal(game.winner.id, game.aggregate.home > game.aggregate.away ? game.home.id : game.away.id);
      } else assert.equal(game.penalties, true);
    }
  }
  const playoff = a.screens.find(screen => screen.title === "Knockout play-offs · first leg");
  for (const game of playoff.matches) {
    assert.ok(a.leagueTable.slice(16, 24).some(row => row.team.id === game.home.id));
    assert.ok(a.leagueTable.slice(8, 16).some(row => row.team.id === game.away.id));
  }
  const roundOf16 = a.screens.find(screen => screen.title === "Round of 16 · first leg");
  assert.deepEqual(roundOf16.matches.map(game => game.away.id), a.leagueTable.slice(0, 8).map(row => row.team.id));
  const last = a.screens.at(-1);
  assert.equal(last.title, "Final");
  assert.equal(last.matches[0].winner.id, a.champion.id);
});

test("Champions League matches use the assigned manager's starting-XI ratings", () => {
  const competition = fakeCompetition();
  const slots = [{ pos: "GK", p: { r: 80 } }, { pos: "CB", p: { r: 80 } },
    { pos: "CM", p: { r: 80 } }, { pos: "ST", p: { r: 95 } }];
  const manager = { name: "One", managerId: "one", str: 80, slots };
  const result = simulateChampionsLeague(competition, [manager], random("manager-slots"));
  const game = result.screens[0].matches.find(item => item.home.human || item.away.human);
  const opponent = game.home.human ? game.away : game.home;
  const expectedGoals = game.home.human ? game.homeXG : game.awayXG;
  const attack = 95 * 0.7 + 80 * 0.3;
  const venue = game.home.human ? 0.08 : -0.08;
  const strength = (attack - 50) * 0.036 + (50 - opponent.str) * 0.036 +
    (80 - opponent.str) * 0.006 + venue;
  assert.ok(Math.abs(expectedGoals - 1.25 * Math.exp(strength)) < 1e-12);
});

test("party rooms expose and select the competition without changing domestic leagues", async () => {
  const competition = { ...fakeCompetition(), id: "champions-league-2026-27", name: "Champions League", season: "2026/2027", countryCode: null };
  const league = { id: "domestic", name: "Domestic", season: "2026/2027", countryCode: "se", clubs: competition.clubs.slice(0, 12) };
  const rooms = createPartyRoomService({ league: { findMany: async () => [league] } }, { competition: async () => competition });
  const options = await rooms.leagueOptions();
  assert.deepEqual(options.map(item => item.id), ["domestic", competition.id]);
  assert.equal(options[1].clubCount, 73);
  const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "host" });
  const guest = rooms.join(host.room.code, { name: "Guest", country: "England" });
  assert.throws(() => rooms.setChampionsDifficulty(host.room.code, guest.token, "league-phase"), /host/);
  assert.throws(() => rooms.setChampionsDifficulty(host.room.code, host.token, "invalid"), /valid/);
  const updated = rooms.setChampionsDifficulty(host.room.code, host.token, "league-phase");
  assert.equal(updated.championsDifficulty, "league-phase");
  assert.equal(rooms.get(host.room.code, guest.token).championsDifficulty, "league-phase");
  await rooms.setLeague(host.room.code, host.token, competition.id);
  const started = await rooms.start(host.room.code, host.token);
  assert.equal(started.selectedLeague.id, competition.id);
  rooms.setRule(host.room.code, host.token, 1);
  const spin = rooms.spinFormation(host.room.code, host.token);
  const draft = await rooms.setFormation(host.room.code, host.token, spin.formation);
  assert.ok(competition.leaguePhase.some(club => club.id === draft.currentClub.id));
  assert.throws(() => rooms.setChampionsDifficulty(host.room.code, host.token, "all"), /lobby/);
});

test("a missing competition roster does not block domestic party rooms", async () => {
  const clubs = fakeCompetition().clubs.slice(0, 12);
  const prisma = { league: { findMany: async () => [{ id: "domestic", name: "Domestic", season: "2026/2027", clubs }] } };
  const rooms = createPartyRoomService(prisma, { competition: async () => { throw new Error("Club missing"); } });
  const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "host" });
  assert.equal((await rooms.leagueOptions()).length, 2);
  await assert.rejects(rooms.setLeague(host.room.code, host.token, "champions-league-2026-27"), /Club missing/);
  await rooms.setLeague(host.room.code, host.token, "domestic");
  assert.equal((await rooms.start(host.room.code, host.token)).selectedLeague.id, "domestic");
});

test("a completed party competition saves rated manager XIs and can continue after elimination", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  const elements = new Map(), saved = [], timers = [];
  const app = {
    set innerHTML(value) {
      if (this.firstElementChild) this.firstElementChild.isConnected = false;
      this.firstElementChild = { isConnected: true };
      this.html = value;
      elements.clear();
      for (const match of value.matchAll(/id="([^"]+)"/g)) elements.set(match[1], { onclick: null, textContent: "" });
    },
  };
  const club = { id: "club", name: "Club", association: "test" };
  const manager = { name: "Manager", managerId: "member", country: "Sweden", you: true, slots: [] };
  const S = { league: { clubs: [club] }, teams: [manager], form: "4-3-3", partyCode: "ROOM", partyRoom: { memberId: "member", simulationSeed: "seed", formationSpinId: "draft" } };
  const context = vm.createContext({
    S, app, $: selector => elements.get(selector.slice(1)), Math,
    unlockAchievement: async () => {}, championsLeagueWinAchievement, playersForClub: async () => [], slotsFor: () => [], place: () => {},
    rating: () => 80, createPartySimulationRandom: () => Math.random,
    simulateChampionsLeague: () => {
      const team = { ...club, managerId: "member", managerName: "Manager", human: true, str: 80 };
      return { champion: team, assignments: [team], eliminated: [], allMatches: [], leagueTable: [],
        screens: [{ title: "Test", matches: [], eliminated: [team] }] };
    },
    teamLabelHTML: team => team.name, flagForCountry: country => country, esc: value => String(value), pitchHTML: () => "",
    recordSeasonResult: async () => {}, highestPartyPlacement: () => false,
    savePartyGame: async (standings, teams) => saved.push({ standings, teams }),
    setTimeout: (callback, delay) => { assert.equal(delay, 1400); timers.push(callback); },
    clearPartySession: () => {}, leagues: () => {},
  });
  vm.runInContext(code, context);
  await vm.runInContext("championsLeague()", context);
  assert.equal(timers.length, 1);
  timers.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(elements.get("competition-leave"));
  assert.equal(timers.length, 0);
  elements.get("competition-next").onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].teams[0].str, 80);
});

test("leaving after solo elimination saves the qualifying stage once", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  const elements = new Map(), timers = [], saved = [];
  let left = false;
  const app = {
    set innerHTML(value) {
      if (this.firstElementChild) this.firstElementChild.isConnected = false;
      this.firstElementChild = { isConnected: true };
      elements.clear();
      for (const match of value.matchAll(/id="([^"]+)"/g)) elements.set(match[1], {});
    },
  };
  const mine = { id: "mine", name: "Club", managerName: "Manager", managerId: "solo", human: true, str: 80 };
  const winner = { id: "winner", name: "Winner", str: 75 };
  const context = vm.createContext({
    S: { league: { clubs: [] }, teams: [{ name: "Manager", country: "Sweden", slots: [] }], form: "4-3-3", draftId: "draft" },
    app, $: selector => elements.get(selector.slice(1)), Math,
    unlockAchievement: async () => {}, playersForClub: async () => [], slotsFor: () => [], rating: () => 80,
    simulateChampionsLeague: () => ({ champion: winner, assignments: [mine], eliminated: [mine],
      allMatches: [], leagueTable: [], screens: [{ title: "First qualifying round · second leg", matches: [], eliminated: [mine] }] }),
    esc: value => String(value), flagForCountry: () => "", teamLabelHTML: team => team.name,
    recordSeasonResult: async () => {}, savePartyGame: async (...args) => { saved.push(args); return true; },
    leagues: () => { left = true; }, setTimeout: callback => timers.push(callback),
  });
  vm.runInContext(code, context);
  await vm.runInContext("championsLeague()", context);
  timers.shift()();
  await new Promise(resolve => setImmediate(resolve));
  await elements.get("competition-leave").onclick();
  assert.equal(left, true);
  assert.equal(saved.length, 1);
  assert.equal(saved[0][0].find(row => row.name === "Manager").stage, "First qualifying round");
});

test("manager matches show a popup and one highlighted aggregate winner", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  const elements = new Map(), popups = [], timers = [];
  const app = {
    set innerHTML(value) {
      if (this.firstElementChild) this.firstElementChild.isConnected = false;
      this.firstElementChild = { isConnected: true };
      this.html = value;
      elements.clear();
      for (const match of value.matchAll(/id="([^"]+)"/g)) elements.set(match[1], {});
    },
  };
  const manager = { id: "club", name: "Original club", managerName: "Manager", managerId: "solo", country: "Sweden", human: true, str: 80, slots: [{ p: { name: "Scorer", pos: "ST" } }] };
  const opponent = { id: "other", name: "Opponent", str: 80, slots: [{ p: { name: "Other scorer", pos: "ST" } }] };
  const game = { home: manager, away: opponent, homeGoals: 1, awayGoals: 2, aggregate: { home: 3, away: 2 }, winner: manager };
  const S = { league: { clubs: [] }, teams: [{ name: "Manager", country: "Sweden", you: true, slots: [] }], form: "4-3-3" };
  const context = vm.createContext({
    S, app, $: selector => elements.get(selector.slice(1)), Math,
    unlockAchievement: async () => {}, playersForClub: async () => [], slotsFor: () => [], place: () => {},
    rating: () => 80, createPartySimulationRandom: () => () => 0.5, goalWeights: { ST: 6 },
    matchAchievements,
    simulateChampionsLeague: () => ({ champion: manager, assignments: [manager], eliminated: [], allMatches: [game], leagueTable: [], screens: [{ title: "Second leg", matches: [game] }] }),
    teamLabelHTML: team => team.name, flagForCountry: country => `[${country}]`, esc: value => String(value),
    showMatchPopup: async (...args) => popups.push(args), pitchHTML: () => "", leagues: () => {},
    setTimeout: (callback, delay) => { assert.equal(delay, 1400); timers.push(callback); },
  });
  vm.runInContext(code, context);
  await vm.runInContext("championsLeague()", context);
  assert.equal(elements.has("competition-next"), false);
  timers.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(popups.length, 1);
  assert.equal(popups[0][3].length, 3);
  assert.match(app.html, /\[Sweden\]<span>Manager<\/span>/);
  assert.match(app.html, /agg 3–2/);
  assert.match(app.html, /class="pl match-result manager-match" role="group" aria-label="Manager match"/);
  assert.equal((app.html.match(/tie-winner/g) || []).length, 1);
  assert.doesNotMatch(app.html, /Winner:|Original club/);
  assert.equal(elements.has("competition-next"), false);
  assert.equal(timers.length, 1);
  app.innerHTML = "<h1>Another page</h1>";
  timers.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.html, "<h1>Another page</h1>");
});

test("party manager matches are highlighted in qualifying and knockouts, but not the league phase", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  const timers = [];
  const app = {
    set innerHTML(value) {
      if (this.firstElementChild) this.firstElementChild.isConnected = false;
      this.firstElementChild = { isConnected: true };
      this.html = value;
    },
  };
  const mine = { id: "mine", name: "Mine", managerName: "Me", managerId: "member", human: true, slots: [] };
  const other = { id: "other", name: "Other", managerName: "Friend", managerId: "friend", human: true, slots: [] };
  const bot1 = { id: "bot1", name: "Bot 1", slots: [] };
  const bot2 = { id: "bot2", name: "Bot 2", slots: [] };
  const game = (home, away) => ({ home, away, homeGoals: 0, awayGoals: 0 });
  const screens = [
    { title: "First qualifying round", matches: [game(mine, bot1), game(bot2, other), game(bot1, bot2)] },
    { title: "League phase", matches: [game(mine, bot1)], table: [] },
    { title: "Knockout play-offs", matches: [game(mine, other), game(bot1, bot2)] },
  ];
  const S = { league: { clubs: [] }, teams: [{ name: "Me", managerId: "member", you: true, slots: [] }],
    form: "4-3-3", partyCode: "ROOM", partyRoom: { memberId: "member", simulationSeed: "seed" } };
  const context = vm.createContext({
    S, app, Math, unlockAchievement: async () => {}, playersForClub: async () => [],
    slotsFor: () => [], place: () => {}, rating: () => 80, createPartySimulationRandom: () => () => 0.5,
    goalWeights: {}, matchAchievements, showMatchPopup: async () => {},
    simulateChampionsLeague: () => ({ champion: mine, assignments: [mine, other], eliminated: [], allMatches: [], leagueTable: [], screens }),
    teamLabelHTML: team => team.name, flagForCountry: () => "", esc: value => String(value),
    setTimeout: callback => timers.push(callback),
  });
  vm.runInContext(code, context);
  await vm.runInContext("championsLeague()", context);
  for (const [index, expected] of [2, 0, 1].entries()) {
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((app.html.match(/class="pl match-result manager-match"/g) || []).length, expected, `screen ${index}`);
    assert.equal((app.html.match(/class="pl match-result"/g) || []).length, screens[index].matches.length - expected);
  }
});

test("Champions League evaluates the manager's away comeback from popup goal order", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  const elements = new Map(), timers = [], unlocked = [], popups = [];
  const app = {
    set innerHTML(value) {
      if (this.firstElementChild) this.firstElementChild.isConnected = false;
      this.firstElementChild = { isConnected: true };
      elements.clear();
      for (const match of value.matchAll(/id="([^"]+)"/g)) elements.set(match[1], {});
    },
  };
  const manager = { id: "manager", name: "Club", managerName: "Manager", managerId: "solo", slots: [{ p: { id: "mine", name: "Mine", pos: "ST" } }] };
  const other = { id: "other", name: "Other", slots: [{ p: { id: "theirs", name: "Theirs", pos: "ST" } }] };
  const game = { home: other, away: manager, homeGoals: 2, awayGoals: 3 };
  const numbers = [0.1,0.1, 0.1,0.2, 0.1,0.3, 0.1,0.4, 0.1,0.5];
  const context = vm.createContext({
    S: { league: { clubs: [] }, teams: [{ name: "Manager", you: true, slots: [] }], form: "4-3-3" }, app,
    $: selector => elements.get(selector.slice(1)), Math,
    unlockAchievement: async value => unlocked.push(value), playersForClub: async () => [], slotsFor: () => [], place: () => {}, rating: () => 80,
    createPartySimulationRandom: () => () => numbers.shift(), goalWeights: { ST: 6 }, matchAchievements,
    simulateChampionsLeague: () => ({ champion: manager, assignments: [manager], eliminated: [], allMatches: [game], leagueTable: [],
      screens: [{ title: "First leg", matches: [game] }] }),
    teamLabelHTML: team => team.name, flagForCountry: () => "", esc: value => String(value),
    showMatchPopup: async (...args) => popups.push(args), setTimeout: callback => timers.push(callback),
  });
  vm.runInContext(code, context);
  await vm.runInContext("championsLeague()", context);
  timers.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(popups[0][3], event => event.t), ["h", "h", "a", "a", "a"]);
  assert.deepEqual(unlocked, ["first_draft", "hat_trick", "comeback_two"]);
});

test("competition screens advance automatically through the final", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  const elements = new Map(), timers = [], saved = [], achievements = [];
  const app = {
    set innerHTML(value) {
      if (this.firstElementChild) this.firstElementChild.isConnected = false;
      this.firstElementChild = { isConnected: true };
      this.html = value;
      elements.clear();
      for (const match of value.matchAll(/id="([^"]+)"/g)) elements.set(match[1], {});
    },
  };
  const manager = { id: "club", name: "Club", managerName: "Manager", managerId: "solo", country: "Sweden", human: true, str: 80 };
  const context = vm.createContext({
    S: { league: { clubs: [] }, teams: [{ name: "Manager", you: true, slots: [] }], form: "4-3-3", championsDifficulty: "after-first" }, app,
    $: selector => elements.get(selector.slice(1)), Math,
    unlockAchievement: async code => achievements.push(code), championsLeagueWinAchievement, playersForClub: async () => [], slotsFor: () => [], place: () => {}, rating: () => 80,
    simulateChampionsLeague: () => ({ champion: manager, assignments: [manager], eliminated: [], allMatches: [], leagueTable: [],
      screens: [{ title: "First leg", matches: [] }, { title: "Second leg", matches: [] }] }),
    teamLabelHTML: team => team.name, flagForCountry: country => country, esc: value => String(value),
    pitchHTML: () => "", leagues: () => {}, recordSeasonResult: async (...args) => saved.push(args), savePartyGame: async () => true,
    setTimeout: (callback, delay) => { assert.equal(delay, 1400); timers.push(callback); },
  });
  vm.runInContext(code, context);
  await vm.runInContext("championsLeague()", context);
  for (const expected of ["First leg", "Second leg", "win the Champions League"]) {
    assert.equal(timers.length, 1);
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(app.html.includes(expected));
  }
  assert.equal(timers.length, 0);
  assert.equal(saved.length, 1);
  assert.deepEqual(achievements, ["first_draft", "champions_win_after_first"]);
});

test("the final screen switches between competition ranking, every score and manager formations", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  for (const isParty of [false, true]) {
    const elements = new Map(), timers = [], saved = [], recorded = [];
    const app = {
      set innerHTML(value) {
        if (this.firstElementChild) this.firstElementChild.isConnected = false;
        this.firstElementChild = { isConnected: true };
        this.html = value;
        elements.clear();
        for (const match of value.matchAll(/id="([^"]+)"/g)) {
          elements.set(match[1], { attrs: {}, setAttribute(name, val) { this.attrs[name] = val; } });
        }
      },
    };
    const mine = { id: "mine", name: "Mine club", managerName: "Manager", managerId: isParty ? "member" : "solo",
      human: true, str: 80, slots: [{ p: { name: "My player", pos: "ST" } }] };
    const winner = { id: "winner", name: "Winner club", str: 83, slots: [{ p: { name: "Winner", pos: "ST" } }] };
    if (isParty) Object.assign(winner, { managerName: "Friend", managerId: "friend", human: true });
    const bot1 = { id: "bot1", name: "Bot One", str: 75, slots: [{ p: { name: "Bot", pos: "ST" } }] };
    const bot2 = { id: "bot2", name: "Bot Two", str: 70, slots: [{ p: { name: "Bot", pos: "ST" } }] };
    const first = { home: mine, away: bot1, homeGoals: 1, awayGoals: 0 };
    const second = { home: bot1, away: mine, homeGoals: 3, awayGoals: 0,
      aggregate: { home: 3, away: 1 }, winner: bot1 };
    const league = { home: bot1, away: bot2, homeGoals: 2, awayGoals: 0 };
    const final = { home: winner, away: bot1, homeGoals: 1, awayGoals: 1, winner, penalties: true };
    const screens = [
      { title: "First qualifying round · first leg", matches: [first] },
      { title: "First qualifying round · second leg", matches: [second], eliminated: [mine] },
      { title: "League phase · matchday 1 of 8", matches: [league], table: [], eliminated: [bot2] },
      { title: "Final", matches: [final], eliminated: [bot1] },
    ];
    const assignments = isParty ? [mine, winner] : [mine];
    const S = { league: { clubs: [] }, teams: assignments.map(team => ({
      name: team.managerName, managerId: team.managerId, you: team.id === mine.id, slots: team.slots,
    })), form: "4-3-3", draftId: "draft" };
    if (isParty) { S.partyCode = "ROOM"; S.partyRoom = { memberId: "member", simulationSeed: "seed" }; }
    const context = vm.createContext({
      S, app, $: selector => elements.get(selector.slice(1)), Math,
      unlockAchievement: async () => {}, playersForClub: async () => [], slotsFor: () => [], place: () => {},
      rating: () => 80, createPartySimulationRandom: () => () => 0.5, goalWeights: { ST: 6 },
      matchAchievements: () => ({ winStreak: 0, achievements: [] }), showMatchPopup: async () => {},
      simulateChampionsLeague: () => ({ champion: winner, assignments, eliminated: [mine, bot2, bot1],
        allMatches: [first, second, league, final], leagueTable: [{ team: bot1 }, { team: bot2 }], screens }),
      teamLabelHTML: team => team.name, flagForCountry: () => "", esc: value => String(value),
      pitchHTML: team => `<pitch>${team.managerName}</pitch>`, championsLeagueWinAchievement,
      recordSeasonResult: async (...args) => recorded.push(args), highestPartyPlacement: () => false,
      savePartyGame: async standings => {
        saved.push(standings);
        elements.get("party-save-status").textContent = "Saved to Recent Games.";
        return true;
      },
      setTimeout: callback => timers.push(callback),
    });
    vm.runInContext(code, context);
    await vm.runInContext("championsLeague()", context);
    for (let i = 0; i < screens.length; i++) {
      timers.shift()();
      await new Promise(resolve => setImmediate(resolve));
      if (i === 1) {
        assert.ok(elements.get("competition-next"));
        elements.get("competition-next").onclick();
        await new Promise(resolve => setImmediate(resolve));
        i++;
      }
    }
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));

    assert.match(app.html, /Final competition ranking/);
    const winnerName = isParty ? "Friend" : "Winner club";
    assert.ok(app.html.indexOf(winnerName, app.html.indexOf("Final competition ranking")) <
      app.html.indexOf("Manager", app.html.indexOf("Final competition ranking")));
    assert.equal(recorded.length, 1);
    assert.equal(saved.length, 1);
    assert.deepEqual(Array.from(saved[0], row => row.name), [winnerName, "Bot One", "Bot Two", "Manager"]);
    assert.equal(saved[0].find(row => row.name === "Manager").stage, "First qualifying round");
    assert.equal(saved[0].find(row => row.name === "Bot One").clubId, "bot1");
    if (isParty) assert.equal(saved[0].find(row => row.name === "Friend").stage, "Winner");

    elements.get("competition-tab-scores").onclick();
    const scores = elements.get("competition-view").innerHTML;
    assert.equal((scores.match(/class="competition-history-row"/g) || []).length, 4);
    for (const screen of screens) assert.ok(scores.includes(screen.title));
    assert.match(scores, /agg 3–1/);
    assert.match(scores, /<small>pens<\/small>/);
    assert.equal(elements.get("competition-tab-scores").attrs["aria-pressed"], "true");
    assert.equal(elements.get("competition-tab-table").attrs["aria-pressed"], "false");

    elements.get("competition-tab-team-0").onclick();
    assert.match(elements.get("competition-view").innerHTML, /<pitch>Manager<\/pitch>/);
    if (isParty) {
      elements.get("competition-tab-team-1").onclick();
      assert.match(elements.get("competition-view").innerHTML, /<pitch>Friend<\/pitch>/);
      assert.equal(elements.get("party-save-status").textContent, "Saved to Recent Games.");
    } else assert.equal(elements.has("competition-tab-team-1"), false);
    elements.get("competition-tab-table").onclick();
    assert.match(elements.get("competition-view").innerHTML, /Final competition ranking/);
    assert.equal(recorded.length, 1);
    assert.equal(saved.length, 1);
  }
});

test("party wins unlock only the selected pool and elimination does not unlock it", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function championsLeague()"), source.indexOf("/* ---- Final ---- */"));
  for (const wins of [true, false]) {
    const elements = new Map(), timers = [], achievements = [];
    const app = {
      set innerHTML(value) {
        if (this.firstElementChild) this.firstElementChild.isConnected = false;
        this.firstElementChild = { isConnected: true };
        elements.clear();
        for (const match of value.matchAll(/id="([^"]+)"/g)) elements.set(match[1], {});
      },
    };
    const manager = { id: "club", name: "Club", managerName: "Manager", managerId: "member", human: true, str: 80 };
    const other = { id: "other", name: "Other", str: 75 };
    const context = vm.createContext({
      S: { league: { clubs: [] }, teams: [{ name: "Manager", you: true, slots: [] }], form: "4-3-3", partyCode: "ROOM",
        partyRoom: { memberId: "member", simulationSeed: "seed", championsDifficulty: "league-phase" } },
      app, $: selector => elements.get(selector.slice(1)), Math,
      unlockAchievement: async value => achievements.push(value), championsLeagueWinAchievement,
      playersForClub: async () => [], slotsFor: () => [], place: () => {}, rating: () => 80,
      createPartySimulationRandom: () => Math.random,
      simulateChampionsLeague: () => ({ champion: wins ? manager : other, assignments: [manager], eliminated: wins ? [other] : [manager],
        allMatches: [], leagueTable: [], screens: wins ? [] : [{ title: "Eliminated", matches: [], eliminated: [manager] }] }),
      teamLabelHTML: team => team.name, flagForCountry: () => "", esc: value => String(value), pitchHTML: () => "",
      recordSeasonResult: async () => {}, highestPartyPlacement: () => false, savePartyGame: async () => true,
      clearPartySession: () => {}, leagues: () => {},
      setTimeout: callback => timers.push(callback),
    });
    vm.runInContext(code, context);
    await vm.runInContext("championsLeague()", context);
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    if (!wins) await elements.get("competition-leave").onclick();
    assert.deepEqual(achievements, wins ? ["first_draft", "champions_win_league_phase"] : ["first_draft"]);
  }
});
