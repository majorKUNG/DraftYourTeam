import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { positionCodes, slotsFor } from "../formation-positions.js";
import { PartyGameError, createPartyGameService } from "../party-game-service.js";

function createMemoryPrisma() {
  const games = [];
  let nextId = 0;
  return {
    games,
    partyGame: {
      findUnique: async ({ where }) =>
        games.find((game) =>
          where.id ? game.id === where.id : game.roomCode === where.roomCode,
        ) || null,
      findMany: async ({ take }) =>
        [...games]
          .sort((a, b) => b.completedAt - a.completedAt || b.id.localeCompare(a.id))
          .slice(0, take),
      create: async ({ data }) => {
        if (games.some((game) => game.roomCode === data.roomCode)) {
          const error = new Error("Unique constraint failed.");
          error.code = "P2002";
          throw error;
        }
        const game = {
          id: `game-${++nextId}`,
          completedAt: new Date(Date.UTC(2026, 11, nextId)),
          ...data,
        };
        games.push(game);
        return { id: game.id };
      },
    },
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
  assert.equal((await games.get(recorded.id)).userTeams[0].country, "Sweden");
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
  assert.match(html, /Round 1 · Alice picked/);
  assert.match(html, /\/club-emblems\/1\.png/);
  assert.match(html, /Club &lt;One&gt;/);
  assert.match(html, /70 <small class="pick-chat-penalty">-10<\/small>/);

  context.clubs = [];
  assert.throws(() => vm.runInContext("partyGameTeams(teams,clubs)", context), /club details are unavailable/);
  context.manager = sampleGame().userTeams[0];
  const legacy = vm.runInContext("recentGamePickFeed(manager)", context);
  assert.match(legacy, /Pick order and clubs were not saved/);
  assert.ok(legacy.indexOf("Player 0") < legacy.indexOf("Player 10"));
  assert.doesNotMatch(legacy, /Round \d/);
});
