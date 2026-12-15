import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Database from "better-sqlite3";
import { AuthError, createAuthService } from "../auth-service.js";

function createMemoryPrisma() {
  const users = [];
  const sessions = [];
  const progress = [];
  const achievements = [];
  const completedDrafts = [];
  const historicalPartyParticipants = [];
  let nextId = 0;
  return {
    users,
    sessions,
    progress,
    achievements,
    completedDrafts,
    historicalPartyParticipants,
    historicalPartyParticipant: {
      findMany: async ({ where }) => historicalPartyParticipants.filter(item => item.userId === where.userId),
    },
    league: {
      findUnique: async ({ where }) => where.id === "league-1" ? { id: where.id } : null,
    },
    user: {
      findUnique: async ({ where }) =>
        users.find(
          (user) =>
            user.id === where.id || user.usernameNormalized === where.usernameNormalized,
        ) || null,
      findMany: async () => users.map(user => ({
        ...user,
        completedDrafts: completedDrafts.filter(draft => draft.userId === user.id),
        historicalPartyGames: historicalPartyParticipants.filter(item => item.userId === user.id),
      })),
      create: async ({ data }) => {
        if (users.some((user) => user.usernameNormalized === data.usernameNormalized)) {
          const error = new Error("Unique constraint failed.");
          error.code = "P2002";
          throw error;
        }
        const user = {
          id: `user-${++nextId}`,
          currentStreak: 0,
          lastPlayedDate: null,
          country: null,
          ...data,
        };
        users.push(user);
        return { id: user.id, username: user.username, country: user.country };
      },
      update: async ({ where, data }) => {
        const user = users.find((item) => item.id === where.id);
        Object.assign(user, data);
        return user;
      },
    },
    userSession: {
      create: async ({ data }) => {
        const session = { id: `session-${++nextId}`, ...data };
        sessions.push(session);
        return session;
      },
      findUnique: async ({ where }) => {
        const session = sessions.find((item) => item.tokenHash === where.tokenHash);
        if (!session) return null;
        const user = users.find((item) => item.id === session.userId);
        return {
          id: session.id,
          expiresAt: session.expiresAt,
          user: { id: user.id, username: user.username, country: user.country },
        };
      },
      deleteMany: async ({ where }) => {
        const previousLength = sessions.length;
        for (let index = sessions.length - 1; index >= 0; index--) {
          if (
            (where.id && sessions[index].id === where.id) ||
            (where.tokenHash && sessions[index].tokenHash === where.tokenHash)
          ) {
            sessions.splice(index, 1);
          }
        }
        return { count: previousLength - sessions.length };
      },
    },
    savedDraftProgress: {
      findUnique: async ({ where }) =>
        progress.find((item) => item.userId === where.userId) || null,
      upsert: async ({ where, create, update }) => {
        let saved = progress.find((item) => item.userId === where.userId);
        if (saved) Object.assign(saved, update);
        else {
          saved = { id: `progress-${++nextId}`, ...create };
          progress.push(saved);
        }
        return saved;
      },
      deleteMany: async ({ where }) => {
        const previousLength = progress.length;
        for (let index = progress.length - 1; index >= 0; index--) {
          if (progress[index].userId === where.userId) progress.splice(index, 1);
        }
        return { count: previousLength - progress.length };
      },
    },
    userAchievement: {
      create: async ({ data }) => {
        if (achievements.some((item) => item.userId === data.userId && item.code === data.code)) {
          const error = new Error("Unique constraint failed.");
          error.code = "P2002";
          throw error;
        }
        const achievement = { id: `achievement-${++nextId}`, ...data };
        achievements.push(achievement);
        return achievement;
      },
      count: async ({ where }) =>
        achievements.filter((item) => item.userId === where.userId).length,
      findMany: async ({ where }) =>
        achievements
          .filter((item) => item.userId === where.userId)
          .map(({ code }) => ({ code })),
    },
    completedDraft: {
      create: async ({ data }) => {
        if (completedDrafts.some(item => item.userId === data.userId && item.draftId === data.draftId)) {
          const error = new Error("Unique constraint failed.");
          error.code = "P2002";
          throw error;
        }
        completedDrafts.push({ companions: null, matchWins: null, leagueWon: null, partyHighest: null, legacyPartyStats: false, ...data });
      },
      findUnique: async ({ where }) =>
        completedDrafts.find(item => item.userId === where.userId_draftId.userId &&
          item.draftId === where.userId_draftId.draftId) || null,
      count: async ({ where }) =>
        completedDrafts.filter(item => item.userId === where.userId && item.mode === where.mode).length,
      findMany: async ({ where }) =>
        completedDrafts.filter(item => item.userId === where.userId),
      updateMany: async ({ where, data }) => {
        const matching = completedDrafts.filter(item => item.userId === where.userId && item.draftId === where.draftId &&
          (where.companions !== null || item.companions === null) &&
          (where.matchWins !== null || item.matchWins === null) &&
          (where.partyHighest !== null || item.partyHighest === null));
        matching.forEach(item => Object.assign(item, data));
        return { count: matching.length };
      },
    },
  };
}

test("username suggestions use a bounded, case-insensitive literal prefix", async () => {
  const users = [
    { username: "A_One", usernameNormalized: "a_one" },
    { username: "A_Two", usernameNormalized: "a_two" },
    { username: "AXOther", usernameNormalized: "axother" },
    ...Array.from({ length: 12 }, (_, index) => ({
      username: `Bob${String(index).padStart(2, "0")}`,
      usernameNormalized: `bob${String(index).padStart(2, "0")}`,
    })),
  ];
  const auth = createAuthService({ user: { findMany: async ({ where, take, orderBy, select }) => {
    assert.deepEqual(orderBy, { usernameNormalized: "asc" });
    assert.deepEqual(select, { username: true });
    return users.filter(user => user.usernameNormalized >= where.usernameNormalized.gte &&
      user.usernameNormalized < where.usernameNormalized.lt)
      .sort((a, b) => a.usernameNormalized.localeCompare(b.usernameNormalized))
      .slice(0, take).map(({ username }) => ({ username }));
  } } });
  assert.deepEqual(await auth.searchUsernames("A_"), [{ username: "A_One" }, { username: "A_Two" }]);
  assert.equal((await auth.searchUsernames("B")).length, 10);
  for (const invalid of ["", "%", "name with spaces", "x".repeat(25)]) {
    await assert.rejects(auth.searchUsernames(invalid), { status: 400 });
  }
});

test("completed drafts are counted once per mode and unlock separate milestones", async () => {
  const prisma = createMemoryPrisma();
  const auth = createAuthService(prisma);
  const { user } = await auth.register("Manager_1", "secure-password");
  const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  for (let i = 1; i <= 4; i++) await auth.recordCompletedDraft(user.id, id(i), "solo");
  await auth.recordCompletedDraft(user.id, id(1), "solo");
  assert.equal((await auth.getProfile(user.id)).achievements.includes("five_solo_drafts"), false);
  await auth.recordCompletedDraft(user.id, id(5), "solo");
  for (let i = 6; i <= 10; i++) await auth.recordCompletedDraft(user.id, id(i), "party");
  const profile = await auth.getProfile(user.id);
  assert.equal(profile.achievements.includes("five_solo_drafts"), true);
  assert.equal(profile.achievements.includes("five_party_drafts"), true);
  assert.equal(profile.statistics.soloDrafts, 5);
  assert.equal(profile.statistics.partyDrafts, 5);
  assert.equal(prisma.completedDrafts.length, 10);
  await assert.rejects(auth.recordCompletedDraft(user.id, id(1), "party"), { status: 409 });
  await assert.rejects(auth.recordCompletedDraft(user.id, "invalid", "solo"), { status: 400 });
});

test("profile statistics count results once and rank party partners by display name", async () => {
  const prisma = createMemoryPrisma();
  const auth = createAuthService(prisma);
  const { user } = await auth.register("Manager_1", "secure-password");
  const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  await auth.recordCompletedDraft(user.id, id(1), "party", ["Alex", "Sam"]);
  await auth.recordCompletedDraft(user.id, id(2), "party", ["alex", "Pat", "Alex"]);
  await auth.recordCompletedDraft(user.id, id(3), "solo");
  await auth.recordCompletedDraft(user.id, id(1), "party", ["Alex", "Sam"]);
  await auth.recordSeasonResult(user.id, id(1), 8, true, true);
  await auth.recordSeasonResult(user.id, id(1), 8, true, true);
  await auth.recordSeasonResult(user.id, id(3), 5, false);
  const { statistics } = await auth.getProfile(user.id);
  assert.deepEqual(statistics, {
    soloDrafts: 1, partyDrafts: 2, soloWins: 0, partyLeagueWins: 1, partyHighestWins: 1,
    mostPlayedWith: [{ name: "Alex", count: 2 }],
  });
  await assert.rejects(auth.recordSeasonResult(user.id, id(1), 9, true), { status: 409 });
  await assert.rejects(auth.recordSeasonResult(user.id, id(1), 8, true, false), { status: 409 });
  await assert.rejects(auth.recordSeasonResult(user.id, id(3), 5, false, true), { status: 400 });
  await assert.rejects(auth.recordSeasonResult(user.id, id(4), 1, false), { status: 404 });
  await assert.rejects(auth.recordCompletedDraft(user.id, id(4), "party", Array(8).fill("Alex")), { status: 400 });
});

test("historical account matches enrich party results without duplicating legacy draft statistics", async () => {
  const prisma = createMemoryPrisma();
  const auth = createAuthService(prisma);
  const { user } = await auth.register("Manager_1", "secure-password");
  const draftId = "00000000-0000-4000-8000-000000000001";
  await auth.recordCompletedDraft(user.id, draftId, "party", ["Alex"]);
  await auth.recordSeasonResult(user.id, draftId, 8, true, true);
  prisma.completedDrafts[0].legacyPartyStats = true;
  const standings = [
    { name: "CPU", isManager: false }, { name: "MANAGER_1", isManager: true },
    { name: "Alex", isManager: true }
  ];
  prisma.historicalPartyParticipants.push({
    userId: user.id, managerName: "MANAGER_1", game: { standings: JSON.stringify(standings) }
  });
  const { statistics } = await auth.getProfile(user.id);
  assert.deepEqual(statistics, {
    soloDrafts: 0, partyDrafts: 1, soloWins: 0, partyLeagueWins: 0, partyHighestWins: 1,
    mostPlayedWith: [{ name: "Alex", count: 1 }]
  });
  prisma.historicalPartyParticipants[0].game.standings = "invalid";
  await assert.rejects(auth.getProfile(user.id), { status: 500 });
});

test("leaderboards use profile statistics, rank accounts deterministically and limit to ten", async () => {
  const prisma = createMemoryPrisma();
  const auth = createAuthService(prisma);
  for (let i = 0; i < 12; i++) {
    const username = `User${String(i).padStart(2, "0")}`;
    prisma.users.push({ id: username, username, usernameNormalized: username.toLowerCase(), country: i === 0 ? "Sweden" : null });
  }
  prisma.completedDrafts.push(
    { userId: "User00", mode: "solo", companions: null, leagueWon: true },
    { userId: "User00", mode: "party", companions: null, leagueWon: true, partyHighest: true, legacyPartyStats: true },
    { userId: "User01", mode: "party", companions: null, leagueWon: true, partyHighest: true, legacyPartyStats: false }
  );
  prisma.historicalPartyParticipants.push({
    userId: "User00", managerName: "User00", game: { standings: JSON.stringify([
      { name: "User00", isManager: true }, { name: "Guest", isManager: true }
    ]) }
  });
  for (const metric of ["soloDrafts", "soloWins", "partyDrafts", "partyLeagueWins", "partyHighestWins"]) {
    const board = await auth.getLeaderboard(metric);
    assert.equal(board.metric, metric);
    assert.equal(board.entries.length, 10);
    for (const entry of board.entries) {
      assert.deepEqual(Object.keys(entry).sort(), ["amount", "country", "username"]);
      assert.equal(entry.amount, (await auth.getProfile(entry.username)).statistics[metric]);
    }
    assert.ok(board.entries.every((entry, index, entries) => index === 0 || entries[index - 1].amount >= entry.amount));
  }
  const party = await auth.getLeaderboard("partyLeagueWins");
  assert.deepEqual(party.entries.slice(0, 2), [
    { username: "User00", country: "Sweden", amount: 1 },
    { username: "User01", country: null, amount: 1 }
  ]);
  await assert.rejects(auth.getLeaderboard("mostPlayedWith"), { status: 400 });
  await auth.setCountry("User01", "Brazil");
  assert.equal((await auth.getLeaderboard("soloDrafts")).entries[1].country, "Brazil");
  await assert.rejects(auth.setCountry("User01", "not a country"), { status: 400 });
});

test("country migration uses the latest available matched historical country", async () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE User (id TEXT PRIMARY KEY);
      CREATE TABLE PartyGame (id TEXT PRIMARY KEY, completedAt TEXT NOT NULL, standings TEXT NOT NULL);
      CREATE TABLE HistoricalPartyParticipant (gameId TEXT, userId TEXT, managerName TEXT);
      INSERT INTO User VALUES ('u1'), ('u2');`);
    const insert = db.prepare("INSERT INTO PartyGame VALUES (?, ?, ?)");
    insert.run("old", "2026-01-01", JSON.stringify([{ name: "ALICE", isManager: true, country: "Sweden" }]));
    insert.run("new", "2026-02-01", JSON.stringify([{ name: "ALICE", isManager: true, country: "Brazil" }]));
    insert.run("unknown", "2026-03-01", JSON.stringify([{ name: "ALICE", isManager: true, country: "" }]));
    db.exec("INSERT INTO HistoricalPartyParticipant VALUES ('old','u1','ALICE'),('new','u1','ALICE'),('unknown','u1','ALICE')");
    db.exec(await readFile(new URL("../prisma/migrations/20261208110000_add_leaderboard_country/migration.sql", import.meta.url), "utf8"));
    assert.deepEqual(db.prepare("SELECT id, country FROM User ORDER BY id").all(), [
      { id: "u1", country: "Brazil" }, { id: "u2", country: null }
    ]);
  } finally { db.close(); }
});

test("historical migration matches existing accounts once and skips ambiguous games", async () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE User (id TEXT PRIMARY KEY, usernameNormalized TEXT UNIQUE);
      CREATE TABLE PartyGame (id TEXT PRIMARY KEY, standings TEXT NOT NULL);
      CREATE TABLE CompletedDraft (id TEXT PRIMARY KEY, mode TEXT NOT NULL);
      INSERT INTO User VALUES ('u1', 'alice'), ('u2', 'bob');
      INSERT INTO CompletedDraft VALUES ('d1', 'party'), ('d2', 'solo');`);
    const insert = db.prepare("INSERT INTO PartyGame VALUES (?, ?)");
    insert.run("g1", JSON.stringify([{ name: "ALICE", isManager: true }, { name: "Bob", isManager: true }]));
    insert.run("g2", JSON.stringify([{ name: "Alice", isManager: true }, { name: " alice ", isManager: true }]));
    insert.run("g3", JSON.stringify([{ name: "LaterUser", isManager: true }, { name: "CPU", isManager: false }]));
    db.exec(await readFile(new URL("../prisma/migrations/20261208100000_profile_party_results/migration.sql", import.meta.url), "utf8"));
    db.exec("INSERT INTO User VALUES ('u3', 'lateruser')");
    assert.deepEqual(db.prepare("SELECT gameId, userId, managerName FROM HistoricalPartyParticipant ORDER BY userId").all(), [
      { gameId: "g1", userId: "u1", managerName: "ALICE" },
      { gameId: "g1", userId: "u2", managerName: "Bob" }
    ]);
    assert.deepEqual(db.prepare("SELECT id, legacyPartyStats FROM CompletedDraft ORDER BY id").all(), [
      { id: "d1", legacyPartyStats: 1 }, { id: "d2", legacyPartyStats: 0 }
    ]);
  } finally { db.close(); }
});

test("league achievement codes require an existing league", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  const profile = await auth.unlockAchievement(user.id, "league_win:league-1");
  assert.equal(profile.achievements.includes("league_win:league-1"), true);
  await assert.rejects(auth.unlockAchievement(user.id, "league_win:unknown"), { status: 400 });
});

function sampleDraft() {
  return {
    version: 1,
    leagueId: "league-1",
    leagueName: "Premier League",
    season: "2026/2027",
    rule: 1,
    formation: "4-3-3",
    round: 2,
    currentClubId: "club-1",
    teams: [{
      name: "Manager",
      you: true,
      picks: [{
        slotIndex: 0,
        ratingPenalty: 0,
        player: {
          id: "player-1",
          name: "Player One",
          nationalityCode: "se",
          position: "ST",
          overallRating: 80,
          clubId: "club-1",
        },
      }],
    }],
  };
}

test("registration hashes passwords and creates a persistent session", async () => {
  const prisma = createMemoryPrisma();
  const auth = createAuthService(prisma);

  const registered = await auth.register("Manager_1", "secure-password");
  assert.equal(registered.user.username, "Manager_1");
  assert.equal(prisma.users[0].passwordHash.startsWith("scrypt$"), true);
  assert.notEqual(prisma.users[0].passwordHash, "secure-password");
  assert.notEqual(prisma.sessions[0].tokenHash, registered.token);
  assert.deepEqual(await auth.authenticate(registered.token), registered.user);
});

test("login is case-insensitive and rejects incorrect credentials", async () => {
  const auth = createAuthService(createMemoryPrisma());
  await auth.register("Manager_1", "secure-password");

  const loggedIn = await auth.login("manager_1", "secure-password");
  assert.equal(loggedIn.user.username, "Manager_1");
  await assert.rejects(auth.login("manager_1", "wrong-password"), {
    status: 401,
    message: "Invalid username or password.",
  });
});

test("accounts save, restore, and discard validated solo draft progress", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const registered = await auth.register("Manager_1", "secure-password");

  const saved = { ...sampleDraft(), draftId: "00000000-0000-4000-8000-000000000001" };
  await auth.saveDraftProgress(registered.user.id, saved);
  assert.deepEqual(await auth.getDraftProgress(registered.user.id), saved);
  await auth.clearDraftProgress(registered.user.id);
  assert.equal(await auth.getDraftProgress(registered.user.id), null);
});

test("saved draft progress rejects invalid formations and slot indexes", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const registered = await auth.register("Manager_1", "secure-password");
  const invalid = sampleDraft();
  invalid.formation = "not-a-formation";

  await assert.rejects(auth.saveDraftProgress(registered.user.id, invalid), AuthError);
});

test("saved drafts reject invalid completion identities", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  await assert.rejects(auth.saveDraftProgress(user.id, { ...sampleDraft(), draftId: "invalid" }), { status: 400 });
});

test("saved drafts preserve and validate offered club history", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  const saved = { ...sampleDraft(), clubHistory: ["club-1", "club-1"] };
  await auth.saveDraftProgress(user.id, saved);
  assert.deepEqual(await auth.getDraftProgress(user.id), saved);
  await assert.rejects(auth.saveDraftProgress(user.id, { ...saved, clubHistory: ["club-1", "other"] }), { status: 400 });
  await assert.rejects(auth.saveDraftProgress(user.id, { ...saved, clubHistory: ["club-1", "club-1", "club-1"] }), { status: 400 });
  await assert.rejects(auth.saveDraftProgress(user.id, { ...saved, clubHistory: ["", "club-1"] }), { status: 400 });
  const legacy = sampleDraft();
  await auth.saveDraftProgress(user.id, legacy);
  assert.deepEqual(await auth.getDraftProgress(user.id), legacy);
});

test("saved drafts preserve pick rounds and reject invalid or duplicate rounds", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  const saved = sampleDraft();
  saved.teams[0].picks[0].round = 1;
  await auth.saveDraftProgress(user.id, saved);
  assert.deepEqual(await auth.getDraftProgress(user.id), saved);
  const invalid = structuredClone(saved);
  invalid.teams[0].picks[0].round = 2;
  await assert.rejects(auth.saveDraftProgress(user.id, invalid), { status: 400 });
  invalid.round = 3;
  invalid.teams[0].picks.push({ ...structuredClone(invalid.teams[0].picks[0]), slotIndex: 1,
    player: { ...invalid.teams[0].picks[0].player, id: "player-2" } });
  await assert.rejects(auth.saveDraftProgress(user.id, invalid), { status: 400 });
});

test("saved Champions League drafts preserve their difficulty and accept legacy snapshots", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  const saved = { ...sampleDraft(), leagueId: "champions-league-2026-27", championsDifficulty: "league-phase" };
  await auth.saveDraftProgress(user.id, saved);
  assert.deepEqual(await auth.getDraftProgress(user.id), saved);
  await assert.rejects(auth.saveDraftProgress(user.id, { ...saved, championsDifficulty: "invalid" }), { status: 400 });
  await assert.rejects(auth.saveDraftProgress(user.id, { ...saved, leagueId: "domestic" }), { status: 400 });
  delete saved.championsDifficulty;
  await auth.saveDraftProgress(user.id, saved);
  assert.deepEqual(await auth.getDraftProgress(user.id), saved);
});

test("play streak increments once per UTC day and unlocks its seven-day achievement", async () => {
  const prisma = createMemoryPrisma();
  let now = Date.UTC(2026, 11, 1, 23, 30);
  const auth = createAuthService(prisma, { now: () => now });
  const registered = await auth.register("Manager_1", "secure-password");

  for (let day = 1; day <= 7; day += 1) {
    const profile = await auth.recordPlay(registered.user.id);
    assert.equal(profile.streak, day);
    assert.equal((await auth.recordPlay(registered.user.id)).streak, day);
    now += 24 * 60 * 60 * 1000;
  }

  assert.deepEqual((await auth.getProfile(registered.user.id)).achievements, ["streak_7_days"]);
  assert.equal((await auth.getProfile(registered.user.id)).achievementCount, 1);
  assert.deepEqual(prisma.achievements.map(({ code }) => code), ["streak_7_days"]);

  now += 24 * 60 * 60 * 1000;
  assert.equal((await auth.recordPlay(registered.user.id)).streak, 1);
  assert.equal((await auth.getProfile(registered.user.id)).achievementCount, 1);
});

test("achievement unlocks are allow-listed and idempotent", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const registered = await auth.register("Manager_1", "secure-password");

  await auth.unlockAchievement(registered.user.id, "first_draft");
  assert.equal(
    (await auth.unlockAchievement(registered.user.id, "first_draft")).achievementCount,
    1,
  );
  assert.deepEqual((await auth.getProfile(registered.user.id)).achievements, ["first_draft"]);
  await assert.rejects(auth.unlockAchievement(registered.user.id, "unknown"), AuthError);
});

test("Champions League pool achievements persist independently for accounts", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  for (const code of ["champions_win_all", "champions_win_after_first", "champions_win_after_second", "champions_win_league_phase"]) {
    await auth.unlockAchievement(user.id, code);
  }
  assert.deepEqual((await auth.getProfile(user.id)).achievements,
    ["champions_win_all", "champions_win_after_first", "champions_win_after_second", "champions_win_league_phase"]);
});

test("new match achievements are accepted and saved for accounts", async () => {
  const auth = createAuthService(createMemoryPrisma());
  const { user } = await auth.register("Manager_1", "secure-password");
  const codes = ["player_four_goals", "player_five_goals", "team_six_goals", "team_seven_goals", "comeback_two", "comeback_three", "lost_lead_two", "lost_lead_three"];
  for (const code of codes) await auth.unlockAchievement(user.id, code);
  assert.deepEqual((await auth.getProfile(user.id)).achievements, codes);
});
