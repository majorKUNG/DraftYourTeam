import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { positionCodes, slotsFor } from "../formation-positions.js";
import { PartyGameError, createPartyGameService, createSoloGameService } from "../party-game-service.js";
import { simulateChampionsLeague } from "../champions-league.js";
import { createPartySimulationRandom } from "../party-simulation-random.js";
import { MAX_PARTY_GAME_SNAPSHOT_BYTES } from "../party-limits.js";

function createMemoryPrisma() {
  const games = [];
  const soloGames = [];
  let nextId = 0;
  const table = (records, key) => ({
    findUnique: async ({ where }) =>
      records.find((game) => where.id ? game.id === where.id : game[key] === where[key]) || null,
    findMany: async ({ take }) =>
      [...records].sort((a, b) => b.completedAt - a.completedAt || b.id.localeCompare(a.id)).slice(0, take),
    create: async ({ data }) => {
      if (records.some((game) => game[key] === data[key])) {
        const error = new Error("Unique constraint failed.");
        error.code = "P2002";
        throw error;
      }
      const game = { id: `game-${++nextId}`, completedAt: new Date(Date.UTC(2026, 11, nextId)), ...data };
      records.push(game);
      return { id: game.id };
    },
  });
  return {
    games,
    soloGames,
    partyGame: table(games, "roomCode"),
    soloGame: table(soloGames, "draftId"),
  };
}

function sampleGame(roomCode = "ABC234") {
  const slots = slotsFor("4-3-3");
  return {
    roomCode,
    leagueName: "Premier League",
    season: "2026/2027",
    formation: "4-3-3",
    standings: [
      {
        name: "Alice",
        isManager: true,
        country: "Sweden",
        played: 38,
        wins: 24,
        draws: 8,
        losses: 6,
        goalsFor: 70,
        goalsAgainst: 30,
        points: 80,
        rating: 81.2,
      },
      {
        name: "Arsenal",
        isManager: false,
        country: "",
        played: 38,
        wins: 22,
        draws: 9,
        losses: 7,
        goalsFor: 65,
        goalsAgainst: 35,
        points: 75,
        rating: 79.5,
      },
    ],
    userTeams: [
      {
        name: "Alice",
        country: "Sweden",
        rating: 81.2,
        picks: slots.map((slot, slotIndex) => ({
          slotIndex,
          position: slot.pos,
          ratingPenalty: 0,
          player: {
            id: `player-${slotIndex}`,
            name: `Player ${slotIndex}`,
            nationalityCode: "se",
            position: slot.pos,
            overallRating: 80,
          },
        })),
      },
    ],
  };
}

test("party games persist table and manager XIs and are idempotent by room", async () => {
  const prisma = createMemoryPrisma();
  const games = createPartyGameService(prisma);

  const recorded = await games.record(sampleGame());
  const duplicate = await games.record({ ...sampleGame(), leagueName: "Changed name" });
  assert.equal(duplicate.id, recorded.id);
  assert.equal(duplicate.leagueName, "Premier League");
  assert.equal(duplicate.standings.length, 2);
  assert.equal(duplicate.userTeams[0].picks.length, 11);

  const recent = await games.list();
  assert.equal(recent.length, 1);
  assert.deepEqual(recent[0].managerNames, ["Alice"]);
  assert.equal(recent[0].managers[0].country, "Sweden");
  assert.equal((await games.get(recorded.id)).userTeams[0].country, "Sweden");
});

test("solo games persist independently, order by completion and are idempotent by draft", async () => {
  const prisma = createMemoryPrisma();
  const solo = createSoloGameService(prisma);
  const party = createPartyGameService(prisma);
  const input = { ...sampleGame(), draftId: "00000000-0000-4000-8000-000000000001" };
  delete input.roomCode;
  input.standings.reverse();
  const saved = await solo.record(input);
  assert.equal((await solo.record({ ...input, leagueName: "Changed" })).id, saved.id);
  assert.equal((await solo.get(saved.id)).userTeams[0].picks.length, 11);
  assert.equal((await solo.list())[0].managers[0].placement, 2);
  assert.equal((await solo.list())[0].managers[0].rating, 81.2);
  assert.equal((await party.list()).length, 0);
  const next = structuredClone(input);
  next.draftId = "00000000-0000-4000-8000-000000000002";
  next.leagueName = "Champions League";
  next.standings.find(team => team.isManager).stage = "Semi-finals";
  await solo.record(next);
  const recent = await solo.list();
  assert.equal(recent[0].managers[0].stage, "Semi-finals");
  assert.equal(recent[1].id, saved.id);
  assert.equal((await solo.get(recent[0].id)).standings.find(team => team.isManager).stage, "Semi-finals");
  await assert.rejects(solo.record({ ...input, draftId: "bad" }), { status: 400 });
  await assert.rejects(solo.record({ ...input, userTeams: [input.userTeams[0], input.userTeams[0]] }), { status: 400 });
});

test("solo and party standings preserve optional club IDs", async () => {
  for (const mode of ["solo", "party"]) {
    const prisma = createMemoryPrisma();
    const games = mode === "solo" ? createSoloGameService(prisma) : createPartyGameService(prisma);
    const input = sampleGame();
    if (mode === "solo") {
      input.draftId = "00000000-0000-4000-8000-000000000001";
      delete input.roomCode;
    }
    input.standings[1].clubId = "arsenal-club";
    const saved = await games.record(input);
    assert.equal((await games.get(saved.id)).standings[1].clubId, "arsenal-club");
    assert.equal(saved.standings[0].clubId, undefined);
    input.standings[1].clubId = "";
    await assert.rejects(games.record(input), { status: 400, message: "Club ID is invalid." });
  }
});

test("party games reject invalid rooms, standings, and incomplete XIs", async () => {
  const games = createPartyGameService(createMemoryPrisma());

  await assert.rejects(games.record(sampleGame("invalid")), PartyGameError);

  const incomplete = sampleGame();
  incomplete.userTeams[0].picks.pop();
  await assert.rejects(games.record(incomplete), {
    status: 400,
    message: "A manager XI must contain eleven players.",
  });
});

test("party games save eight manager XIs and reject a ninth", async () => {
  const games = createPartyGameService(createMemoryPrisma());
  const game = sampleGame();
  const managerStanding = game.standings[0];
  const managerTeam = game.userTeams[0];
  game.standings = Array.from({ length: 8 }, (_, index) => ({
    ...managerStanding, name: `Manager ${index}`
  }));
  game.userTeams = Array.from({ length: 8 }, (_, index) => ({
    ...managerTeam, name: `Manager ${index}`
  }));
  const saved = await games.record(game);
  assert.equal(saved.userTeams.length, 8);
  assert.deepEqual((await games.list())[0].managerNames, game.userTeams.map(team => team.name));
  assert.equal((await games.get(saved.id)).userTeams.length, 8);

  game.roomCode = "DEF234";
  game.standings.push({ ...managerStanding, name: "Ninth" });
  game.userTeams.push({ ...managerTeam, name: "Ninth" });
  await assert.rejects(games.record(game), { status: 400, message: "Manager team data is invalid." });
});

test("party games preserve pick rounds and draft clubs and validate complete history", async () => {
  const games = createPartyGameService(createMemoryPrisma());
  const game = sampleGame();
  game.userTeams[0].picks.forEach((pick, index) => {
    pick.round = 11 - index;
    pick.club = { id: `club-${index}`, name: `Club ${index}` };
  });
  const saved = await games.record(game);
  const reloaded = await games.get(saved.id);
  assert.equal(reloaded.userTeams[0].picks[0].round, 11);
  assert.deepEqual(reloaded.userTeams[0].picks[0].club, { id: "club-0", name: "Club 0" });
  assert.equal(reloaded.userTeams[0].picks[10].round, 1);

  const duplicateRound = structuredClone(game);
  duplicateRound.roomCode = "DEF234";
  duplicateRound.userTeams[0].picks[1].round = 11;
  await assert.rejects(games.record(duplicateRound), { status: 400, message: "Draft pick order is invalid." });
  const missingClub = structuredClone(game);
  missingClub.roomCode = "GHJ234";
  delete missingClub.userTeams[0].picks[1].club;
  await assert.rejects(games.record(missingClub), { status: 400, message: "Draft club ID is invalid." });
  const partialHistory = structuredClone(game);
  partialHistory.roomCode = "JKL234";
  delete partialHistory.userTeams[0].picks[1].round;
  await assert.rejects(games.record(partialHistory), { status: 400, message: "Draft pick order is invalid." });
});

test("Champions League manager scores survive saving without duplicating head-to-head matches", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("function saveChampionsMatches("), source.indexOf("async function savePartyGame("));
  const context = vm.createContext({});
  vm.runInContext(code, context);
  const alice = { id: "club-a", name: "Club A", managerName: "Alice", managerId: "a", country: "Sweden", human: true };
  const bob = { id: "club-b", name: "Club B", managerName: "Bob", managerId: "b", country: "England", human: true };
  const bot = { id: "bot", name: "Bot" };
  const other = { id: "other", name: "Other Bot" };
  const match = (home, away) => ({ home, away, homeGoals: 2, awayGoals: 1 });
  const screens = [{ phase: "qualifier", title: "First qualifying round · first leg", matches: [match(alice, bot), match(bot, other)] },
    ...Array.from({ length: 8 }, (_, index) => ({ phase: "league", title: `League phase · matchday ${index + 1} of 8`,
      matches: index === 0 ? [match(alice, bob)] : [match(alice, bot), match(bob, other)] })),
    { phase: "knockout", title: "Final", matches: [{ ...match(bob, alice), aggregate: { home: 3, away: 3 }, penalties: true, winner: bob }] }];
  const game = sampleGame();
  game.leagueName = "Champions League";
  game.standings.push({ ...game.standings[0], name: "Bob", country: "England" });
  game.userTeams.push({ ...structuredClone(game.userTeams[0]), name: "Bob", country: "England" });
  context.game = game;
  context.teams = [{ managerId: "a" }, { managerId: "b" }];
  context.screens = screens;
  vm.runInContext("saveChampionsMatches(game.userTeams,teams,screens)", context);
  const all = game.userTeams.flatMap(team => team.matches);
  assert.equal(all.filter(item => item.phase === "league").length, 15);
  assert.equal(all.filter(item => item.home.name === "Alice" && item.away.name === "Bob").length, 1);
  assert.ok(all.every(item => item.home.isManager || item.away.isManager));
  const games = createPartyGameService(createMemoryPrisma());
  const saved = await games.record(game);
  const loaded = await games.get(saved.id);
  assert.deepEqual(loaded.userTeams, saved.userTeams);
  const final = loaded.userTeams.flatMap(team => team.matches).find(item => item.title === "Final");
  assert.deepEqual(final.aggregate, { home: 3, away: 3 });
  assert.equal(final.winner, "home");
  assert.equal(final.penalties, true);

  const partial = structuredClone(game);
  delete partial.userTeams[1].matches;
  await assert.rejects(games.record(partial), { status: 400 });
  const duplicate = structuredClone(game);
  duplicate.userTeams[0].matches.push(structuredClone(duplicate.userTeams[0].matches[0]));
  await assert.rejects(games.record(duplicate), { status: 400 });
  const invalidPhase = structuredClone(game);
  invalidPhase.userTeams[0].matches[0].phase = "unknown";
  await assert.rejects(games.record(invalidPhase), { status: 400 });
});

test("large eight-manager Champions League snapshots fit and preserve eight league matches", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("function saveChampionsMatches("), source.indexOf("async function savePartyGame("));
  const clubs = Array.from({ length: 73 }, (_, index) => ({
    id: String(index).padEnd(128, "x"), name: String(index).padEnd(100, "n"), association: `c${index % 20}`, str: 65,
  }));
  const competition = {
    clubs, firstRound: Array.from({ length: 14 }, (_, index) => clubs.slice(index * 2, index * 2 + 2)),
    secondRound: clubs.slice(28, 38), playOff: clubs.slice(38, 42), leaguePhase: clubs.slice(42),
  };
  const managers = Array.from({ length: 8 }, (_, index) => ({
    name: String(index).padEnd(30, "M"), country: "Sweden", managerId: `m${index}`, str: 100, slots: [],
  }));
  const result = simulateChampionsLeague(competition, managers, createPartySimulationRandom({ simulationSeed: "max-0" }));
  const picks = slotsFor("4-3-3").map((slot, index) => ({
    slotIndex: index, position: slot.pos, ratingPenalty: 0, round: index + 1,
    club: { id: "c".repeat(128), name: "c".repeat(100) },
    player: { id: "p".repeat(128), name: "p".repeat(100), nationalityCode: "se", position: "ST", overallRating: 80 },
  }));
  const userTeams = managers.map(team => ({ name: team.name, country: team.country, rating: 100, picks: structuredClone(picks) }));
  const context = vm.createContext({ userTeams, managers, screens: result.screens });
  vm.runInContext(code + "\nsaveChampionsMatches(userTeams,managers,screens)", context);
  const row = (name, isManager) => ({ name, isManager, country: isManager ? "Sweden" : "", played: 20,
    wins: 10, draws: 5, losses: 5, goalsFor: 50, goalsAgainst: 20, points: 35, rating: 100 });
  const competitionTable = result.leagueTable.map(item => ({
    id: item.team.id, name: item.team.managerName || item.team.name, isManager: Boolean(item.team.human),
    country: item.team.country || "", played: item.played, wins: item.wins, draws: item.draws,
    losses: item.losses, goalsFor: item.gf, goalsAgainst: item.ga, points: item.points,
  }));
  const game = { roomCode: "ABC234", leagueName: "Champions League", season: "2026/2027", formation: "4-3-3",
    standings: [...managers.map(team => row(team.name, true)), ...clubs.slice(8).map(team => row(team.name, false))],
    userTeams, competitionTable };
  const bytes = Buffer.byteLength(JSON.stringify(game));
  assert.ok(bytes > 128 * 1024 && bytes < MAX_PARTY_GAME_SNAPSHOT_BYTES, `snapshot size: ${bytes}`);
  const service = createPartyGameService(createMemoryPrisma());
  const saved = await service.record(game);
  assert.equal(saved.competitionTable.length, 36);
  assert.ok(saved.competitionTable.every(item => item.played === 8));
  const all = saved.userTeams.flatMap(team => team.matches).filter(match => match.phase === "league");
  const qualified = result.assignments.filter(team => result.leagueTable.some(row => row.team.id === team.id));
  assert.ok(qualified.length > 0);
  for (const team of qualified) assert.equal(all.filter(match => match.home.id === team.id || match.away.id === team.id).length, 8);
  await assert.rejects(service.record({ ...game, extra: "x".repeat(MAX_PARTY_GAME_SNAPSHOT_BYTES) }), { status: 413 });
});

test("recent Champions League tabs show manager matches by phase and selectable formations", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("function renderRecentGame("), source.indexOf("function showCreateRoom("));
  const elements = new Map();
  let html = "", buttons = [];
  const content = {
    set innerHTML(value) {
      html = value;
      elements.clear();
      elements.set("recent-games-back", {});
      buttons = [...value.matchAll(/data-recent-tab="([^"]+)" aria-pressed="(true|false)"/g)]
        .map(match => ({ dataset: { recentTab: match[1] }, pressed: match[2] }));
      if (value.includes('id="recent-manager"')) elements.set("recent-manager", { value: "0" });
    },
  };
  const context = vm.createContext({
    $: selector => selector === "#recent-game-detail" ? content : elements.get(selector.slice(1)),
    document: { querySelectorAll: () => buttons },
    esc: value => String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]),
    flagForCountry: () => "", teamLabelHTML: team => `${team.name}[badge:${team.id}]`, recentGameTeam: manager => manager,
    pitchHTML: team => `<pitch>${team.name}</pitch>`, recentGamePickFeed: () => "", recentGamesPage() {},
  });
  vm.runInContext(code, context);
  const side = (name, isManager = true) => ({ id: name, name, isManager, country: "Sweden" });
  const match = (phase, screen, home = side("Alice"), away = side("Bot", false)) => ({
    phase, screen, order: 0, title: `${phase} ${screen}`, home, away,
    homeGoals: 2, awayGoals: 1, aggregate: null, penalties: false, winner: null,
  });
  const game = {
    leagueName: "Champions League", season: "2026", formation: "4-3-3", roomCode: "ABC234",
    completedAt: "2026-01-01T00:00:00Z", userTeams: [
      { name: "Alice", rating: 80, matches: [match("qualifier", 0), ...Array.from({ length: 8 }, (_, i) => match("league", i + 1)),
        match("knockout", 9, side("Alice"), side("Bob"))] },
      { name: "Bob", rating: 81, matches: [{ ...match("qualifier", 0, side("Bob"), side("Other", false)), order: 1 }] },
    ],
    competitionTable: Array.from({ length: 36 }, (_, index) => ({
      id: `club-${index}`, name: `Team ${index}`, isManager: index === 0, country: index === 0 ? "Sweden" : "",
      played: 8, wins: 3, draws: 2, losses: 3, goalsFor: 10, goalsAgainst: 9, points: 11,
    })),
  };
  context.game = game;
  vm.runInContext('renderRecentGame(game,"party")', context);
  assert.match(html, /id="recent-games-back"[^>]*aria-label="Back to Recent Games">&lt;<\/button>/);
  assert.deepEqual(buttons.map(button => button.dataset.recentTab), ["qualifier", "league", "knockout", "formation"]);
  assert.equal((html.match(/<div class="pl match-result manager-match/g) || []).length, 2);
  assert.doesNotMatch(html, /card competition-history-row/);
  buttons.find(button => button.dataset.recentTab === "league").onclick();
  assert.equal((html.match(/<div class="pl match-result manager-match/g) || []).length, 8);
  assert.match(html, /League phase table/);
  assert.match(html, /Team 35\[badge:club-35\]/);
  assert.doesNotMatch(html, /knockout 9/);
  buttons.find(button => button.dataset.recentTab === "knockout").onclick();
  assert.equal((html.match(/<div class="pl match-result manager-match/g) || []).length, 1);
  assert.match(html, /Alice/);
  assert.match(html, /Bob/);
  buttons.find(button => button.dataset.recentTab === "formation").onclick();
  assert.match(html, /<pitch>Alice<\/pitch>/);
  elements.get("recent-manager").value = "1";
  elements.get("recent-manager").onchange();
  assert.match(html, /<pitch>Bob<\/pitch>/);

  context.game = { ...game, userTeams: [{ name: "Alice", rating: 80 }], competitionTable: null };
  vm.runInContext('renderRecentGame(game,"solo")', context);
  assert.match(html, /Match scores were not saved for this game/);
  buttons.find(button => button.dataset.recentTab === "league").onclick();
  assert.match(html, /Match scores were not saved for this game/);
  context.game = { ...game, userTeams: [{ name: "Alice", rating: 80, matches: [] }], competitionTable: null };
  vm.runInContext('renderRecentGame(game,"solo")', context);
  assert.match(html, /No manager matches in this stage/);
});

test("recent league tables show club emblems for saved IDs and unambiguous legacy names", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const helpers = source.slice(source.indexOf("const clubBadge="), source.indexOf("const draftRoundHeading="));
  const code = source.slice(source.indexOf("function renderRecentGame("), source.indexOf("function renderRecentChampionsGame("));
  const clubEmblemMap = { clubs: {
    arsenal1: { clubName: "Arsenal", leagueName: "Premier League", emblemPath: "/club-emblems/602.png" },
    arsenal2: { clubName: "Arsenal", leagueName: "Premier League", emblemPath: "/club-emblems/602.png" },
    other: { clubName: "Arsenal", leagueName: "Other League", emblemPath: "/club-emblems/999.png" },
    ambiguous1: { clubName: "United", leagueName: "Premier League", emblemPath: "/club-emblems/1.png" },
    ambiguous2: { clubName: "United", leagueName: "Premier League", emblemPath: "/club-emblems/2.png" },
    unmapped: { clubName: "Unmapped", leagueName: "Premier League", emblemPath: null },
  } };
  const detail = { innerHTML: "" }, back = {};
  const context = vm.createContext({
    clubEmblemMap,
    esc: value => String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]),
    flagForCountry: () => "[flag]",
    $: selector => selector === "#recent-game-detail" ? detail : back,
    document: { querySelectorAll: () => [] },
    recentGamesPage() {},
  });
  vm.runInContext(helpers + code, context);
  const row = (name, extra = {}) => ({ name, isManager: false, played: 1, wins: 1, draws: 0, losses: 0, goalsFor: 2, goalsAgainst: 1, points: 3, ...extra });
  context.game = {
    leagueName: "Premier League", season: "2026", formation: "4-3-3", completedAt: "2026-01-01T00:00:00Z",
    standings: [row("Manager", { isManager: true, country: "Sweden" }), row("Renamed club", { clubId: "arsenal1" }),
      row("Arsenal"), row("Arsenal", { clubId: "unknown-id" }), row("United"), row("Unmapped"), row("Missing <club>")],
    userTeams: [],
  };
  for (const mode of ["solo", "party"]) {
    vm.runInContext(`renderRecentGame(game,"${mode}")`, context);
    assert.equal((detail.innerHTML.match(/src="\/club-emblems\/602\.png"/g) || []).length, 2);
    assert.match(detail.innerHTML, /\[flag\]<span>Manager<\/span>/);
    assert.match(detail.innerHTML, /<span>United<\/span>/);
    assert.match(detail.innerHTML, /<span>Unmapped<\/span>/);
    assert.match(detail.innerHTML, /Missing &lt;club&gt;/);
    assert.doesNotMatch(detail.innerHTML, /club-emblems\/(?:1|2|999)\.png/);
  }
});

test("signed-in home separates Draft and Recent Games choices", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = source.indexOf('function home(message=""){');
  const end = source.indexOf("\n/* ---- Screen 2:", start);
  const elements = new Map([
    ["start-draft", {}],
    ["open-recent-games", {}],
  ]);
  const app = { innerHTML: "" };
  let destination = "";
  let topBarRendered = false;
  let profileStatsLoaded = false;
  const context = vm.createContext({
    app,
    account: { username: "Alice" },
    user: { name: "Alice", country: "Sweden" },
    DB: { countries: ["Sweden"] },
    S: {},
    $: selector => selector === "#app" ? app : elements.get(selector.slice(1)) || null,
    document: { querySelectorAll: () => [] },
    esc: value => String(value),
    flagForCountry: () => "",
    topBarVisible: false,
    profileStatsLoaded: false,
    renderTopBar() { topBarRendered = true; },
    loadProfileStats() { profileStatsLoaded = true; },
    hideTopBar() { context.topBarVisible = false; },
    loadSavedDraftOffer() {},
    leagues() { destination = "draft"; },
    recentGamesPage() { destination = "recent"; },
  });
  vm.runInContext(source.slice(start, end), context);
  vm.runInContext("home()", context);
  assert.equal(context.topBarVisible, true);
  assert.equal(topBarRendered, true);
  assert.equal(profileStatsLoaded, true);
  assert.match(app.innerHTML, /id="start-draft"/);
  assert.match(app.innerHTML, /id="open-recent-games"/);
  assert.match(app.innerHTML, /class="dashboard-choice-icon app-icon app-icon-draft" aria-hidden="true"/);
  assert.match(app.innerHTML, /class="dashboard-choice-icon app-icon app-icon-recent" aria-hidden="true"/);
  assert.doesNotMatch(app.innerHTML, /id="country-picker"|id="league-content"|Select league/);
  await elements.get("start-draft").onclick();
  assert.equal(destination, "draft");
  await elements.get("open-recent-games").onclick();
  assert.equal(destination, "recent");
});

test("top bar keeps its accessible labels and actions with custom icons", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = source.indexOf("function renderTopBar(){");
  const end = source.indexOf("\nfunction guestStatistics(", start);
  const elements = new Map([
    ["#top-bar", { innerHTML: "", hidden: true }],
    ["#topbar-home", {}],
    ["#topbar-profile", {}],
    ["#topbar-achievements", {}],
  ]);
  let destination = "";
  const context = vm.createContext({
    $: selector => elements.get(selector),
    account: { username: "Alice" },
    user: { country: "Sweden" },
    topBarVisible: true,
    profileStats: { streak: 3, achievementCount: 7 },
    esc: value => String(value),
    flagForCountry: () => "",
    partyPollTimer: null,
    home: () => { destination = "home"; },
    showProfile: () => { destination = "profile"; },
    showAchievements: () => { destination = "achievements"; },
  });
  vm.runInContext(source.slice(start, end), context);
  vm.runInContext("renderTopBar()", context);
  const html = elements.get("#top-bar").innerHTML;
  assert.match(html, /aria-label="3 day play streak"/);
  assert.match(html, /aria-label="Main menu"/);
  assert.match(html, /aria-label="View achievements, 7 unlocked"/);
  for (const name of ["streak", "home", "achievements"]) {
    assert.match(html, new RegExp(`class="topbar-icon app-icon app-icon-${name}" aria-hidden="true"`));
  }
  elements.get("#topbar-home").onclick();
  assert.equal(destination, "home");
  elements.get("#topbar-profile").onclick();
  assert.equal(destination, "profile");
  elements.get("#topbar-achievements").onclick();
  assert.equal(destination, "achievements");
  context.topBarVisible = false;
  elements.get("#top-bar").hidden = true;
  elements.get("#top-bar").innerHTML = "";
  vm.runInContext("renderTopBar()", context);
  assert.equal(elements.get("#top-bar").hidden, true);
  assert.equal(elements.get("#top-bar").innerHTML, "");
});

test("Recent Games is a separate page with solo and party history tabs", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = source.indexOf("async function recentGamesPage(){");
  const end = source.indexOf("async function leagues(){", start);
  const elements = new Map([
    ["recent-games-menu", {}],
    ["recent-solo", {}],
    ["recent-party", {}],
  ]);
  const app = { innerHTML: "" };
  const refreshedModes = [];
  const context = vm.createContext({
    app,
    account: { username: "Alice" },
    partyPollTimer: null,
    topBarVisible: true,
    recentGameMode: "solo",
    $: selector => selector === "#app" ? app : elements.get(selector.slice(1)) || null,
    hideTopBar() { context.topBarVisible = false; },
    loadProfileStats() {},
    refreshRecentGames() { refreshedModes.push(context.recentGameMode); },
    clearInterval() {},
    home() { context.wentHome = true; },
    leagues() {},
  });
  vm.runInContext(source.slice(start, end), context);
  await vm.runInContext("recentGamesPage()", context);
  assert.equal(context.topBarVisible, false);
  assert.match(app.innerHTML, /class="league-logo" src="\/assets\/logo.png"/);
  assert.match(app.innerHTML, /id="recent-games-menu"[^>]*aria-label="Back to main menu">&lt;<\/button>/);
  assert.doesNotMatch(app.innerHTML, />Main menu<\/button>/);
  assert.match(app.innerHTML, /id="recent-solo"/);
  assert.match(app.innerHTML, /id="recent-party"/);
  assert.match(app.innerHTML, /id="recent-game-list"/);
  assert.doesNotMatch(app.innerHTML, /Select mode|Select league|id="league-content"/);
  elements.get("recent-party").onclick();
  assert.deepEqual(refreshedModes, ["solo", "party"]);
  elements.get("recent-games-menu").onclick();
  assert.equal(context.wentHome, true);
});

test("league selection back hides the top bar and ignores a pending league request", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function leagues(){"), source.indexOf("/* ---- Shared party rooms ---- */"));
  const target = { isConnected: true, innerHTML: "" };
  const elements = new Map([["leagues-back", {}], ["m1", {}], ["m2", {}], ["league-content", target]]);
  let resolveLeagues;
  const context = vm.createContext({
    S: { mode: "solo" }, DB: { leagues: [] }, app: { innerHTML: "" },
    partyPollTimer: null, topBarVisible: true,
    $: selector => elements.get(selector.slice(1)),
    hideTopBar() { context.topBarVisible = false; },
    loadProfileStats() {},
    apiGet: () => new Promise(resolve => { resolveLeagues = resolve; }),
    home() { context.wentHome = true; target.isConnected = false; },
    clearInterval() {},
  });
  vm.runInContext(code, context);
  const pending = vm.runInContext("leagues()", context);
  assert.equal(context.topBarVisible, false);
  assert.match(context.app.innerHTML, /id="leagues-back"[^>]*aria-label="Back to main menu">&lt;<\/button>/);
  assert.match(context.app.innerHTML, /class="league-logo" src="\/assets\/logo.png"/);
  elements.get("leagues-back").onclick();
  resolveLeagues([{ id: "ignored", clubCount: 20 }]);
  await pending;
  assert.equal(context.wentHome, true);
  assert.equal(context.DB.leagues.length, 0);
});

test("opening a recent game hides the list and keeps back available while loading or on error", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function showRecentGame("), source.indexOf("function recentGameTeam("));
  const list = { hidden: false }, content = { hidden: true, isConnected: true, innerHTML: "" }, back = {};
  let rejectGame;
  const context = vm.createContext({
    $: selector => ({ "#recent-games-list-view": list, "#recent-game-detail": content, "#recent-games-back": back }[selector]),
    apiGet: () => new Promise((resolve, reject) => { rejectGame = reject; }),
    recentGamesPage() { context.returned = true; },
    esc: value => String(value),
  });
  vm.runInContext(code, context);
  const pending = vm.runInContext('showRecentGame("game-1","party")', context);
  assert.equal(list.hidden, true);
  assert.equal(content.hidden, false);
  assert.match(content.innerHTML, /aria-label="Back to Recent Games">&lt;<\/button>/);
  rejectGame(new Error("Unavailable"));
  await pending;
  assert.match(content.innerHTML, /Could not load game/);
  assert.match(content.innerHTML, /aria-label="Back to Recent Games">&lt;<\/button>/);
  back.onclick();
  assert.equal(context.returned, true);
});

test("recent game pick cards use saved order and clubs, with a clear legacy fallback", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  const context = vm.createContext({
    positionCodes,
    esc: value => String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]),
    flagForPlayer: player => `flag-${player.nationalityCode}`,
    clubEmblemMap: { clubs: { "club-1": { emblemPath: "/club-emblems/1.png" } } }
  });
  vm.runInContext(
    section("const clubBadge=", "const draftRoundHeading=") +
    section("function pickChatCard(", "function partyPickFeed(") +
    section("function recentGamePickFeed(", "function renderRecentGame(") +
    section("function partyGameTeams(", "async function savePartyGame("),
    context
  );
  const slots = slotsFor("4-3-3").map((slot, index) => ({
    ...slot,
    p: { playerId: `player-${index}`, name: `Player ${index}`, position: slot.pos,
      nationalityCode: "se", overallRating: 80, ratingPenalty: index === 10 ? 10 : 0,
      clubId: "club-1", round: 11 - index }
  }));
  context.teams = [{ name: "Alice", country: "Sweden", str: 80, slots }];
  context.clubs = [{ id: "club-1", name: "Club <One>" }];
  const teams = vm.runInContext("partyGameTeams(teams,clubs)", context);
  context.manager = teams[0];
  const html = vm.runInContext("recentGamePickFeed(manager)", context);
  assert.ok(html.indexOf("Player 10") < html.indexOf("Player 0"));
  assert.doesNotMatch(html, /Round \d|Alice picked/);
  context.livePick = { name: "Player", position: "ST", overallRating: 80 };
  assert.match(vm.runInContext('pickChatCard(livePick,"Alice")', context), /Alice picked/);
  assert.match(html, /\/club-emblems\/1\.png/);
  assert.match(html, /Club &lt;One&gt;/);
  assert.match(html, /70 <small class="pick-chat-penalty">-10<\/small>/);

  context.clubs = [];
  assert.throws(() => vm.runInContext("partyGameTeams(teams,clubs)", context), /club details are unavailable/);
  assert.throws(() => vm.runInContext("partyGameTeams(teams,clubs,true)", context), /club details are unavailable/);
  delete slots[0].p.round;
  const resumedLegacy = vm.runInContext("partyGameTeams(teams,clubs,true)", context);
  assert.equal(resumedLegacy[0].picks.length, 11);
  assert.ok(resumedLegacy[0].picks.every(pick => !("round" in pick) && !("club" in pick)));
  context.manager = sampleGame().userTeams[0];
  const legacy = vm.runInContext("recentGamePickFeed(manager)", context);
  assert.match(legacy, /Pick order and clubs were not saved/);
  assert.ok(legacy.indexOf("Player 0") < legacy.indexOf("Player 10"));
  assert.doesNotMatch(legacy, /Round \d/);
});

test("recent game mode switching displays at most five and ignores stale requests", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function refreshRecentGames()"), source.indexOf("async function showRecentGame("));
  const target = { isConnected: true, innerHTML: "", querySelectorAll: () => [] };
  const error = { textContent: "" };
  const buttons = Object.fromEntries(["solo", "party"].map(mode => [mode, {
    className: "", setAttribute(name, value) { this[name] = value; }
  }]));
  let resolveSolo;
  const makeGames = mode => Array.from({ length: 7 }, (_, index) => ({
    id: `${mode}-${index}`, leagueName: index ? "League" : "Champions League",
    season: "2026", formation: "4-3-3", completedAt: "2026-01-01T00:00:00Z",
    managers: [{ name: `${mode} ${index}`, country: "Sweden", rating: 80, stage: "Final", placement: 2 }]
  }));
  const context = vm.createContext({
    recentGameMode: "solo",
    $: selector => selector === "#recent-game-list" ? target : selector === "#recent-game-error" ? error : buttons[selector.slice(8)],
    apiGet: path => path.includes("solo") ? new Promise(resolve => { resolveSolo = resolve; }) : Promise.resolve(makeGames("party")),
    flagForLeague: league => `league-flag-${league.name}`,
    flagForCountry: country => `country-flag-${country}`,
    esc: value => String(value),
  });
  vm.runInContext(code, context);
  const slow = vm.runInContext("refreshRecentGames()", context);
  context.recentGameMode = "party";
  await vm.runInContext("refreshRecentGames()", context);
  resolveSolo(makeGames("solo"));
  await slow;
  assert.equal((target.innerHTML.match(/<article class="card room-card recent-game-card clickable-recent-game-card"/g) || []).length, 5);
  assert.match(target.innerHTML, /country-flag-Sweden party 0 · Stage: Final/);
  assert.doesNotMatch(target.innerHTML, /4-3-3|Rating|View game/);
  assert.match(target.innerHTML, /Placement: #2/);
  assert.doesNotMatch(target.innerHTML, /solo 0|party 5/);
  assert.equal(buttons.party["aria-pressed"], "true");
});

test("solo and party recent game cards share styling and open on click or keyboard", async () => {
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("async function refreshRecentGames()"), source.indexOf("async function showRecentGame("));
  const card = { dataset: { recentGame: "game-1" }, onclick: null, onkeydown: null };
  const target = { isConnected: true, innerHTML: "", recentRequest: 0, querySelectorAll: () => [card] };
  const statuses = { "#recent-game-error": { textContent: "" },
    "#recent-solo": { setAttribute() {} }, "#recent-party": { setAttribute() {} } };
  const opened = [];
  const context = vm.createContext({
    recentGameMode: "solo",
    $: selector => selector === "#recent-game-list" ? target : statuses[selector],
    apiGet: async () => [{
      id: "game-1", leagueName: "Premier League", season: "2026/2027", formation: "4-3-3",
      completedAt: "2026-12-10T00:00:00Z",
      managers: [{ name: "Manager", country: "Sweden", rating: 76.2, placement: 2 }],
    }],
    flagForLeague: league => `league-flag-${league.name}`,
    flagForCountry: country => `country-flag-${country}`,
    esc: value => String(value),
    showRecentGame: (...args) => opened.push(args),
  });
  vm.runInContext(code, context);
  await vm.runInContext("refreshRecentGames()", context);
  assert.match(target.innerHTML, /league-flag-Premier League/);
  assert.match(target.innerHTML, /country-flag-Sweden Manager · Placement: #2/);
  assert.doesNotMatch(target.innerHTML, /View game|4-3-3|Rating/);
  assert.match(target.innerHTML, /tabindex="0" role="button"/);
  card.onclick();
  assert.deepEqual(opened, [["game-1", "solo"]]);
  card.onkeydown({ key: " ", preventDefault() {} });
  assert.equal(opened.length, 2);

  context.recentGameMode = "party";
  context.apiGet = async () => [{
    id: "game-1", leagueName: "Champions League", season: "2026/2027", formation: "3-5-2",
    completedAt: "2026-12-10T00:00:00Z",
    managers: [{ name: "Manager", country: "Sweden", rating: 76.2, stage: "Unavailable" }],
  }];
  await vm.runInContext("refreshRecentGames()", context);
  assert.match(target.innerHTML, /league-flag-Champions League/);
  assert.match(target.innerHTML, /country-flag-Sweden Manager · Stage: Unavailable/);
  assert.doesNotMatch(target.innerHTML, /View game|3-5-2|Rating/);
  assert.match(target.innerHTML, /clickable-recent-game-card/);
  card.onclick();
  assert.deepEqual(opened.at(-1), ["game-1", "party"]);
  card.onkeydown({ key: "Enter", preventDefault() {} });
  assert.deepEqual(opened.at(-1), ["game-1", "party"]);
});
