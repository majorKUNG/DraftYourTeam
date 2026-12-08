import { FORMATION_NAMES, slotsFor } from "./formation-positions.js";
import { MAX_PARTY_GAME_SNAPSHOT_BYTES, MAX_PARTY_MEMBERS } from "./party-limits.js";

const RECENT_GAME_LIMIT = 20;

export class PartyGameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requiredText(value, label, maxLength) {
  if (typeof value !== "string") {
    throw new PartyGameError(400, `${label} is invalid.`);
  }
  const text = value.trim();
  if (!text || text.length > maxLength) {
    throw new PartyGameError(400, `${label} is invalid.`);
  }
  return text;
}

function boundedInteger(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 1000) {
    throw new PartyGameError(400, `${label} is invalid.`);
  }
  return value;
}

function boundedRating(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new PartyGameError(400, `${label} is invalid.`);
  }
  return value;
}

function normalizeGame(game) {
  if (!game || typeof game !== "object" || Array.isArray(game)) {
    throw new PartyGameError(400, "Recent game data is invalid.");
  }
  if (Buffer.byteLength(JSON.stringify(game), "utf8") > MAX_PARTY_GAME_SNAPSHOT_BYTES) {
    throw new PartyGameError(413, "Recent game data is too large.");
  }

  const roomCode = requiredText(game.roomCode, "Room code", 6).toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(roomCode)) {
    throw new PartyGameError(400, "Room code is invalid.");
  }
  const leagueName = requiredText(game.leagueName, "League name", 100);
  const season = typeof game.season === "string" ? game.season.trim().slice(0, 30) : "";
  if (!FORMATION_NAMES.includes(game.formation)) {
    throw new PartyGameError(400, "Formation is invalid.");
  }
  if (!Array.isArray(game.standings) || game.standings.length < 2 || game.standings.length > 100) {
    throw new PartyGameError(400, "League table data is invalid.");
  }
  if (!Array.isArray(game.userTeams) || game.userTeams.length < 1 || game.userTeams.length > MAX_PARTY_MEMBERS) {
    throw new PartyGameError(400, "Manager team data is invalid.");
  }

  const standings = game.standings.map((team) => {
    if (!team || typeof team !== "object" || typeof team.isManager !== "boolean") {
      throw new PartyGameError(400, "League table team data is invalid.");
    }
    return {
      name: requiredText(team.name, "Team name", 100),
      isManager: team.isManager,
      country: typeof team.country === "string" ? team.country.trim().slice(0, 40) : "",
      played: boundedInteger(team.played, "Games played"),
      wins: boundedInteger(team.wins, "Wins"),
      draws: boundedInteger(team.draws, "Draws"),
      losses: boundedInteger(team.losses, "Losses"),
      goalsFor: boundedInteger(team.goalsFor, "Goals for"),
      goalsAgainst: boundedInteger(team.goalsAgainst, "Goals against"),
      points: boundedInteger(team.points, "Points"),
      rating: boundedRating(team.rating, "Team rating"),
    };
  });

  const formationSlots = slotsFor(game.formation);
  const userTeams = game.userTeams.map((team) => {
    if (!team || typeof team !== "object" || !Array.isArray(team.picks) || team.picks.length !== 11) {
      throw new PartyGameError(400, "A manager XI must contain eleven players.");
    }
    const seenSlots = new Set();
    const seenRounds = new Set();
    const hasHistory = team.picks.some(pick => pick?.round !== undefined || pick?.club !== undefined);
    const picks = team.picks.map((pick) => {
      const player = pick?.player;
      if (
        !Number.isInteger(pick?.slotIndex) ||
        pick.slotIndex < 0 ||
        pick.slotIndex >= formationSlots.length ||
        seenSlots.has(pick.slotIndex) ||
        pick.position !== formationSlots[pick.slotIndex].pos ||
        !player ||
        typeof player.id !== "string" ||
        player.id.length < 1 ||
        player.id.length > 128 ||
        typeof player.name !== "string" ||
        player.name.length < 1 ||
        player.name.length > 100 ||
        typeof player.position !== "string" ||
        player.position.length > 40 ||
        !Number.isInteger(player.overallRating) ||
        player.overallRating < 0 ||
        player.overallRating > 100 ||
        ![0, 10].includes(pick.ratingPenalty)
      ) {
        throw new PartyGameError(400, "Manager XI player data is invalid.");
      }
      seenSlots.add(pick.slotIndex);
      let history = {};
      if (hasHistory) {
        if (!Number.isInteger(pick.round) || pick.round < 1 || pick.round > 11 || seenRounds.has(pick.round)) {
          throw new PartyGameError(400, "Draft pick order is invalid.");
        }
        seenRounds.add(pick.round);
        history = {
          round: pick.round,
          club: {
            id: requiredText(pick.club?.id, "Draft club ID", 128),
            name: requiredText(pick.club?.name, "Draft club name", 100),
          },
        };
      }
      return {
        slotIndex: pick.slotIndex,
        position: pick.position,
        ratingPenalty: pick.ratingPenalty,
        ...history,
        player: {
          id: player.id,
          name: player.name,
          nationalityCode:
            typeof player.nationalityCode === "string" ? player.nationalityCode.slice(0, 8) : null,
          position: player.position,
          overallRating: player.overallRating,
        },
      };
    });

    return {
      name: requiredText(team.name, "Manager name", 30),
      country: requiredText(team.country, "Manager country", 40),
      rating: boundedRating(team.rating, "Manager team rating"),
      picks: picks.sort((a, b) => a.slotIndex - b.slotIndex),
    };
  });

  if (standings.filter((team) => team.isManager).length !== userTeams.length) {
    throw new PartyGameError(400, "Manager standings do not match the saved XIs.");
  }
  const managerNames = standings.filter((team) => team.isManager).map((team) => team.name).sort();
  const xiNames = userTeams.map((team) => team.name).sort();
  if (managerNames.some((name, index) => name !== xiNames[index])) {
    throw new PartyGameError(400, "Manager standings do not match the saved XIs.");
  }

  return { roomCode, leagueName, season, formation: game.formation, standings, userTeams };
}

function decodeGame(record) {
  try {
    return {
      id: record.id,
      roomCode: record.roomCode,
      leagueName: record.leagueName,
      season: record.season,
      formation: record.formation,
      completedAt: record.completedAt.toISOString(),
      standings: JSON.parse(record.standings),
      userTeams: JSON.parse(record.userTeams),
    };
  } catch {
    throw new PartyGameError(500, "Saved party game data could not be read.");
  }
}

export function createPartyGameService(prisma) {
  async function get(id) {
    if (typeof id !== "string" || !id || id.length > 128) {
      throw new PartyGameError(404, "Recent game not found.");
    }
    const record = await prisma.partyGame.findUnique({ where: { id } });
    if (!record) throw new PartyGameError(404, "Recent game not found.");
    return decodeGame(record);
  }

  async function list() {
    const records = await prisma.partyGame.findMany({
      orderBy: [{ completedAt: "desc" }, { id: "desc" }],
      take: RECENT_GAME_LIMIT,
      select: {
        id: true,
        roomCode: true,
        leagueName: true,
        season: true,
        formation: true,
        userTeams: true,
        completedAt: true,
      },
    });
    return records.map((record) => {
      let userTeams;
      try {
        userTeams = JSON.parse(record.userTeams);
      } catch {
        throw new PartyGameError(500, "Saved party game data could not be read.");
      }
      return {
        id: record.id,
        roomCode: record.roomCode,
        leagueName: record.leagueName,
        season: record.season,
        formation: record.formation,
        managerNames: userTeams.map((team) => team.name),
        completedAt: record.completedAt.toISOString(),
      };
    });
  }

  async function record(gameInput) {
    const game = normalizeGame(gameInput);
    const existing = await prisma.partyGame.findUnique({
      where: { roomCode: game.roomCode },
      select: { id: true },
    });
    if (existing) return get(existing.id);

    let created;
    try {
      created = await prisma.partyGame.create({
        data: {
          roomCode: game.roomCode,
          leagueName: game.leagueName,
          season: game.season,
          formation: game.formation,
          standings: JSON.stringify(game.standings),
          userTeams: JSON.stringify(game.userTeams),
        },
        select: { id: true },
      });
    } catch (error) {
      if (error?.code !== "P2002") throw error;
      const duplicate = await prisma.partyGame.findUnique({
        where: { roomCode: game.roomCode },
        select: { id: true },
      });
      if (!duplicate) throw error;
      return get(duplicate.id);
    }
    return get(created.id);
  }

  return { list, get, record };
}
