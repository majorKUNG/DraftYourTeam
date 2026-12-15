import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { FORMATION_NAMES, slotsFor } from "./formation-positions.js";
import { isAchievementCode, leagueIdFromAchievement, summarizeDraftStats } from "./achievement-rules.js";
import { MAX_PARTY_MEMBERS } from "./party-limits.js";
import { CHAMPIONS_LEAGUE_ID, CHAMPIONS_LEAGUE_DIFFICULTIES } from "./champions-league-data.js";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT_COST = 32_768;
const SCRYPT_KEY_LENGTH = 64;
const DRAFT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROFILE_COUNTRIES = new Set(["Sweden", "England", "Spain", "Italy", "Germany", "France",
  "Brazil", "Argentina", "Netherlands", "Portugal", "Norway", "Denmark", "USA", "Other"]);
const LEADERBOARD_METRICS = new Set(["soloDrafts", "soloWins", "partyDrafts", "partyLeagueWins", "partyHighestWins"]);

function accountStatistics(drafts, historicalGames) {
  const historicalResults = historicalGames.map(({ game, managerName }) => {
    let standings;
    try { standings = JSON.parse(game.standings); }
    catch { throw new AuthError(500, "Saved party standings could not be read."); }
    if (!Array.isArray(standings) || standings.some(team =>
      !team || typeof team.name !== "string" || typeof team.isManager !== "boolean")) {
      throw new AuthError(500, "Saved party standings are invalid.");
    }
    const managers = standings.filter(team => team.isManager);
    const mine = managers.find(team => team.name === managerName);
    if (!mine) throw new AuthError(500, "Historical party account match is invalid.");
    return {
      mode: "party", historical: true,
      leagueWon: standings[0] === mine,
      partyHighest: managers.length >= 2 && managers[0] === mine,
      companions: managers.filter(team => team !== mine).map(team => team.name.trim()),
    };
  });
  return summarizeDraftStats(drafts.map(draft => {
    let companions = [];
    if (draft.companions !== null) {
      try { companions = JSON.parse(draft.companions); }
      catch { throw new AuthError(500, "Saved party companion data could not be read."); }
      if (!Array.isArray(companions) || companions.some(name => typeof name !== "string")) {
        throw new AuthError(500, "Saved party companion data is invalid.");
      }
    }
    return { ...draft, companions };
  }), historicalResults);
}

const draftStatsSelection = { mode: true, companions: true, leagueWon: true, partyHighest: true, legacyPartyStats: true };
const historicalStatsSelection = { managerName: true, game: { select: { standings: true } } };

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      SCRYPT_KEY_LENGTH,
      { N: SCRYPT_COST, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, derivedKey) => {
        if (error) reject(error);
        else resolve(derivedKey);
      },
    );
  });
}

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

function usernameInfo(value) {
  if (typeof value !== "string") {
    throw new AuthError(400, "Username must be 3-24 letters, numbers, underscores, or hyphens.");
  }
  const username = value.trim();
  if (!/^[A-Za-z0-9_-]{3,24}$/.test(username)) {
    throw new AuthError(400, "Username must be 3-24 letters, numbers, underscores, or hyphens.");
  }
  return { username, normalized: username.toLowerCase() };
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    throw new AuthError(400, "Password must be between 8 and 128 characters.");
  }
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function createPasswordHash(password) {
  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt);
  return `scrypt$${SCRYPT_COST}$${salt.toString("base64url")}$${derivedKey.toString("base64url")}`;
}

async function verifyPassword(password, encodedHash) {
  const [algorithm, cost, saltValue, keyValue] = String(encodedHash).split("$");
  if (algorithm !== "scrypt" || Number(cost) !== SCRYPT_COST || !saltValue || !keyValue) {
    return false;
  }
  const salt = Buffer.from(saltValue, "base64url");
  const expectedKey = Buffer.from(keyValue, "base64url");
  if (salt.length !== 16 || expectedKey.length !== SCRYPT_KEY_LENGTH) return false;
  const actualKey = await scrypt(password, salt);
  return timingSafeEqual(actualKey, expectedKey);
}

function validateDraftSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new AuthError(400, "Saved draft data is invalid.");
  }
  if (Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 48 * 1024) {
    throw new AuthError(413, "Saved draft data is too large.");
  }
  if (
    snapshot.version !== 1 ||
    typeof snapshot.leagueId !== "string" ||
    snapshot.leagueId.length < 1 ||
    snapshot.leagueId.length > 128 ||
    (snapshot.draftId !== undefined &&
      (typeof snapshot.draftId !== "string" || !DRAFT_ID_PATTERN.test(snapshot.draftId))) ||
    !FORMATION_NAMES.includes(snapshot.formation) ||
    ![1, 2].includes(snapshot.rule) ||
    (snapshot.championsDifficulty !== undefined &&
      (snapshot.leagueId !== CHAMPIONS_LEAGUE_ID || !CHAMPIONS_LEAGUE_DIFFICULTIES.includes(snapshot.championsDifficulty))) ||
    !Number.isInteger(snapshot.round) ||
    snapshot.round < 1 ||
    snapshot.round > 12 ||
    (snapshot.currentClubId !== null &&
      (typeof snapshot.currentClubId !== "string" || snapshot.currentClubId.length > 128)) ||
    (snapshot.clubHistory !== undefined &&
      (!Array.isArray(snapshot.clubHistory) ||
        snapshot.clubHistory.length > Math.min(11, snapshot.currentClubId ? snapshot.round : snapshot.round - 1) ||
        snapshot.clubHistory.some((id) => typeof id !== "string" || id.length < 1 || id.length > 128) ||
        (snapshot.currentClubId && snapshot.clubHistory.at(-1) !== snapshot.currentClubId))) ||
    !Array.isArray(snapshot.teams) ||
    snapshot.teams.length !== 1
  ) {
    throw new AuthError(400, "Saved draft data is invalid.");
  }

  const formationSlots = slotsFor(snapshot.formation);
  const seenSlots = new Set();
  const seenPlayers = new Set();
  const seenRounds = new Set();
  const teams = snapshot.teams.map((team) => {
    if (
      !team ||
      typeof team.name !== "string" ||
      team.name.length < 1 ||
      team.name.length > 30 ||
      team.you !== true ||
      !Array.isArray(team.picks) ||
      team.picks.length > 11
    ) {
      throw new AuthError(400, "Saved draft team data is invalid.");
    }

    const picks = team.picks.map((pick) => {
      const player = pick?.player;
      if (
        !Number.isInteger(pick?.slotIndex) ||
        pick.slotIndex < 0 ||
        pick.slotIndex >= formationSlots.length ||
        seenSlots.has(pick.slotIndex) ||
        !player ||
        typeof player.id !== "string" ||
        player.id.length < 1 ||
        player.id.length > 128 ||
        seenPlayers.has(player.id) ||
        typeof player.name !== "string" ||
        player.name.length < 1 ||
        player.name.length > 100 ||
        typeof player.position !== "string" ||
        player.position.length > 40 ||
        !Number.isInteger(player.overallRating) ||
        player.overallRating < 0 ||
        player.overallRating > 100 ||
        ![0, 10].includes(pick.ratingPenalty)
        || (pick.round !== undefined &&
          (!Number.isInteger(pick.round) || pick.round < 1 || pick.round >= snapshot.round || seenRounds.has(pick.round)))
      ) {
        throw new AuthError(400, "Saved draft player data is invalid.");
      }
      seenSlots.add(pick.slotIndex);
      seenPlayers.add(player.id);
      if (pick.round !== undefined) seenRounds.add(pick.round);
      return {
        slotIndex: pick.slotIndex,
        ratingPenalty: pick.ratingPenalty,
        ...(pick.round !== undefined ? { round: pick.round } : {}),
        player: {
          id: player.id,
          name: player.name,
          nationalityCode:
            typeof player.nationalityCode === "string" ? player.nationalityCode : null,
          position: player.position,
          overallRating: player.overallRating,
          clubId: typeof player.clubId === "string" ? player.clubId : null,
        },
      };
    });

    return { name: team.name, you: true, picks };
  });

  if (teams[0].picks.length > snapshot.round - 1) {
    throw new AuthError(400, "Saved draft round does not match its picks.");
  }

  return {
    version: 1,
    ...(snapshot.draftId ? { draftId: snapshot.draftId } : {}),
    leagueId: snapshot.leagueId,
    leagueName: typeof snapshot.leagueName === "string" ? snapshot.leagueName.slice(0, 100) : "",
    season: typeof snapshot.season === "string" ? snapshot.season.slice(0, 30) : "",
    rule: snapshot.rule,
    ...(snapshot.championsDifficulty !== undefined ? { championsDifficulty: snapshot.championsDifficulty } : {}),
    formation: snapshot.formation,
    round: snapshot.round,
    currentClubId: snapshot.currentClubId,
    ...(snapshot.clubHistory !== undefined ? { clubHistory: [...snapshot.clubHistory] } : {}),
    teams,
  };
}

export function createAuthService(prisma, { now = () => Date.now() } = {}) {
  async function createSession(user) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now() + SESSION_TTL_MS);
    await prisma.userSession.create({
      data: { userId: user.id, tokenHash: hashToken(token), expiresAt },
    });
    return { token, expiresAt, user: { id: user.id, username: user.username, country: user.country } };
  }

  async function register(usernameValue, password) {
    const { username, normalized } = usernameInfo(usernameValue);
    validatePassword(password);
    const existing = await prisma.user.findUnique({
      where: { usernameNormalized: normalized },
      select: { id: true },
    });
    if (existing) throw new AuthError(409, "That username is already registered.");

    let user;
    try {
      user = await prisma.user.create({
        data: {
          username,
          usernameNormalized: normalized,
          passwordHash: await createPasswordHash(password),
        },
        select: { id: true, username: true, country: true },
      });
    } catch (error) {
      if (error?.code === "P2002") {
        throw new AuthError(409, "That username is already registered.");
      }
      throw error;
    }
    return createSession(user);
  }

  async function login(usernameValue, password) {
    const { username, normalized } = usernameInfo(usernameValue);
    validatePassword(password);
    const user = await prisma.user.findUnique({
      where: { usernameNormalized: normalized },
      select: { id: true, username: true, country: true, passwordHash: true },
    });
    if (!user) {
      await scrypt(password, Buffer.alloc(16));
      throw new AuthError(401, "Invalid username or password.");
    }
    if (!(await verifyPassword(password, user.passwordHash))) {
      throw new AuthError(401, "Invalid username or password.");
    }
    return createSession(user);
  }

  async function authenticate(token) {
    if (typeof token !== "string" || token.length < 32 || token.length > 128) return null;
    const session = await prisma.userSession.findUnique({
      where: { tokenHash: hashToken(token) },
      select: {
        id: true,
        expiresAt: true,
        user: { select: { id: true, username: true, country: true } },
      },
    });
    if (!session) return null;
    if (session.expiresAt.getTime() <= now()) {
      await prisma.userSession.deleteMany({ where: { id: session.id } });
      return null;
    }
    return session.user;
  }

  async function logout(token) {
    if (typeof token !== "string") return;
    await prisma.userSession.deleteMany({ where: { tokenHash: hashToken(token) } });
  }

  async function searchUsernames(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,24}$/.test(value)) {
      throw new AuthError(400, "Enter 1-24 letters, numbers, underscores, or hyphens.");
    }
    const prefix = value.toLowerCase();
    return prisma.user.findMany({
      where: { usernameNormalized: { gte: prefix, lt: `${prefix}\uffff` } },
      orderBy: { usernameNormalized: "asc" },
      select: { username: true },
      take: 10,
    });
  }

  async function getDraftProgress(userId) {
    const saved = await prisma.savedDraftProgress.findUnique({
      where: { userId },
      select: { snapshot: true },
    });
    if (!saved) return null;
    let snapshot;
    try {
      snapshot = JSON.parse(saved.snapshot);
    } catch {
      throw new AuthError(500, "Saved draft data could not be read.");
    }
    return validateDraftSnapshot(snapshot);
  }

  async function saveDraftProgress(userId, snapshot) {
    const normalized = validateDraftSnapshot(snapshot);
    await prisma.savedDraftProgress.upsert({
      where: { userId },
      create: { userId, snapshot: JSON.stringify(normalized) },
      update: { snapshot: JSON.stringify(normalized) },
    });
    return normalized;
  }

  async function clearDraftProgress(userId) {
    await prisma.savedDraftProgress.deleteMany({ where: { userId } });
  }

  async function getProfile(userId) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { currentStreak: true },
    });
    if (!user) throw new AuthError(404, "Account not found.");
    const achievements = await prisma.userAchievement.findMany({
      where: { userId },
      select: { code: true },
      orderBy: { unlockedAt: "asc" },
    });
    const drafts = await prisma.completedDraft.findMany({
      where: { userId },
      select: draftStatsSelection,
      orderBy: { createdAt: "asc" },
    });
    const historicalGames = await prisma.historicalPartyParticipant.findMany({
      where: { userId },
      select: historicalStatsSelection,
    });
    const statistics = accountStatistics(drafts, historicalGames);
    return {
      streak: user.currentStreak,
      achievementCount: achievements.length,
      achievements: achievements.map(({ code }) => code),
      statistics,
    };
  }

  async function getLeaderboard(metric) {
    if (!LEADERBOARD_METRICS.has(metric)) throw new AuthError(400, "Leaderboard statistic is invalid.");
    const users = await prisma.user.findMany({
      select: {
        username: true, usernameNormalized: true, country: true,
        completedDrafts: { select: draftStatsSelection },
        historicalPartyGames: { select: historicalStatsSelection },
      },
    });
    const entries = users.map(user => ({
      username: user.username,
      usernameNormalized: user.usernameNormalized,
      country: user.country,
      amount: accountStatistics(user.completedDrafts, user.historicalPartyGames)[metric],
    }));
    entries.sort((a, b) => b.amount - a.amount ||
      (a.usernameNormalized < b.usernameNormalized ? -1 : a.usernameNormalized > b.usernameNormalized ? 1 : 0));
    return { metric, entries: entries.slice(0, 10).map(({ username, country, amount }) => ({ username, country, amount })) };
  }

  async function setCountry(userId, country) {
    if (typeof country !== "string" || !PROFILE_COUNTRIES.has(country)) {
      throw new AuthError(400, "Country is invalid.");
    }
    return prisma.user.update({ where: { id: userId }, data: { country }, select: { country: true } });
  }

  async function unlockAchievement(userId, code) {
    if (!isAchievementCode(code)) {
      throw new AuthError(400, "Achievement is not recognized.");
    }
    const leagueId = leagueIdFromAchievement(code);
    if (leagueId && !await prisma.league.findUnique({ where: { id: leagueId }, select: { id: true } })) {
      throw new AuthError(400, "Achievement league is not recognized.");
    }
    try {
      await prisma.userAchievement.create({ data: { userId, code } });
    } catch (error) {
      if (error?.code !== "P2002") throw error;
    }
    return getProfile(userId);
  }

  async function recordCompletedDraft(userId, draftId, mode, companions) {
    if (typeof draftId !== "string" || !DRAFT_ID_PATTERN.test(draftId) || !["solo", "party"].includes(mode)) {
      throw new AuthError(400, "Completed draft data is invalid.");
    }
    if (companions !== undefined && (
      mode !== "party" || !Array.isArray(companions) || companions.length >= MAX_PARTY_MEMBERS ||
      companions.some(name => typeof name !== "string" || !name.trim() || name.trim().length > 15)
    )) {
      throw new AuthError(400, "Party companion data is invalid.");
    }
    const savedCompanions = companions === undefined ? null : JSON.stringify(companions.map(name => name.trim()));
    try {
      await prisma.completedDraft.create({ data: { userId, draftId, mode, companions: savedCompanions } });
    } catch (error) {
      if (error?.code !== "P2002") throw error;
      const existing = await prisma.completedDraft.findUnique({
        where: { userId_draftId: { userId, draftId } }
      });
      if (!existing || existing.mode !== mode) throw new AuthError(409, "Draft was already recorded with a different mode.");
      if (savedCompanions !== null && existing.companions === null) {
        await prisma.completedDraft.updateMany({
          where: { userId, draftId, companions: null },
          data: { companions: savedCompanions },
        });
      }
    }
    const count = await prisma.completedDraft.count({ where: { userId, mode } });
    if (count >= 5) await unlockAchievement(userId, mode === "solo" ? "five_solo_drafts" : "five_party_drafts");
    return getProfile(userId);
  }

  async function recordSeasonResult(userId, draftId, matchWins, leagueWon, partyHighest) {
    if (typeof draftId !== "string" || !DRAFT_ID_PATTERN.test(draftId) ||
      !Number.isInteger(matchWins) || matchWins < 0 || matchWins > 1000 || typeof leagueWon !== "boolean" ||
      (partyHighest !== undefined && typeof partyHighest !== "boolean")) {
      throw new AuthError(400, "Season result data is invalid.");
    }
    const draft = await prisma.completedDraft.findUnique({ where: { userId_draftId: { userId, draftId } } });
    if (!draft) throw new AuthError(404, "Completed draft not found.");
    if (draft.mode !== "party" && partyHighest !== undefined) {
      throw new AuthError(400, "Party placement requires a party draft.");
    }
    const updated = await prisma.completedDraft.updateMany({
      where: { userId, draftId, matchWins: null },
      data: { matchWins, leagueWon, ...(partyHighest !== undefined ? { partyHighest } : {}) },
    });
    if (!updated.count) {
      const existing = await prisma.completedDraft.findUnique({ where: { userId_draftId: { userId, draftId } } });
      if (!existing) throw new AuthError(404, "Completed draft not found.");
      if (existing.matchWins !== matchWins || existing.leagueWon !== leagueWon) {
        throw new AuthError(409, "A different result was already saved for this draft.");
      }
      if (partyHighest !== undefined) {
        await prisma.completedDraft.updateMany({
          where: { userId, draftId, partyHighest: null },
          data: { partyHighest },
        });
        const saved = await prisma.completedDraft.findUnique({ where: { userId_draftId: { userId, draftId } } });
        if (saved.partyHighest !== partyHighest) throw new AuthError(409, "A different result was already saved for this draft.");
      }
    }
    return getProfile(userId);
  }

  async function recordPlay(userId) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { currentStreak: true, lastPlayedDate: true },
    });
    if (!user) throw new AuthError(404, "Account not found.");

    const today = new Date(now()).toISOString().slice(0, 10);
    if (user.lastPlayedDate !== today) {
      const yesterday = new Date(`${today}T00:00:00.000Z`);
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      const currentStreak =
        user.lastPlayedDate === yesterday.toISOString().slice(0, 10)
          ? user.currentStreak + 1
          : 1;
      await prisma.user.update({
        where: { id: userId },
        data: { currentStreak, lastPlayedDate: today },
      });
      if (currentStreak >= 7) await unlockAchievement(userId, "streak_7_days");
    }

    return getProfile(userId);
  }

  return {
    register,
    login,
    authenticate,
    logout,
    searchUsernames,
    getDraftProgress,
    saveDraftProgress,
    clearDraftProgress,
    getProfile,
    getLeaderboard,
    setCountry,
    unlockAchievement,
    recordCompletedDraft,
    recordSeasonResult,
    recordPlay,
  };
}
