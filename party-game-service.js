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

function normalizeGame(game, mode) {
  if (!game || typeof game !== "object" || Array.isArray(game)) {
    throw new PartyGameError(400, "Recent game data is invalid.");
  }
  if (Buffer.byteLength(JSON.stringify(game), "utf8") > MAX_PARTY_GAME_SNAPSHOT_BYTES) {
    throw new PartyGameError(413, "Recent game data is too large.");
  }

  const key = mode === "party" ? "roomCode" : "draftId";
  const identifier = requiredText(game[key], mode === "party" ? "Room code" : "Draft ID", mode === "party" ? 6 : 36);
  const id = mode === "party" ? identifier.toUpperCase() : identifier.toLowerCase();
  if (mode === "party" ? !/^[A-HJ-NP-Z2-9]{6}$/.test(id) : !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
    throw new PartyGameError(400, mode === "party" ? "Room code is invalid." : "Draft ID is invalid.");
  }
  const leagueName = requiredText(game.leagueName, "League name", 100);
  const season = typeof game.season === "string" ? game.season.trim().slice(0, 30) : "";
  if (!FORMATION_NAMES.includes(game.formation)) {
    throw new PartyGameError(400, "Formation is invalid.");
  }
  if (!Array.isArray(game.standings) || game.standings.length < 2 || game.standings.length > 100) {
    throw new PartyGameError(400, "League table data is invalid.");
  }
  if (!Array.isArray(game.userTeams) || game.userTeams.length < 1 || game.userTeams.length > (mode === "solo" ? 1 : MAX_PARTY_MEMBERS)) {
    throw new PartyGameError(400, "Manager team data is invalid.");
  }

  const standings = game.standings.map((team) => {
    if (!team || typeof team !== "object" || typeof team.isManager !== "boolean") {
      throw new PartyGameError(400, "League table team data is invalid.");
    }
    return {
      name: requiredText(team.name, "Team name", 100),
      isManager: team.isManager,
      ...(team.clubId !== undefined ? { clubId: requiredText(team.clubId, "Club ID", 128) } : {}),
      country: typeof team.country === "string" ? team.country.trim().slice(0, 40) : "",
      played: boundedInteger(team.played, "Games played"),
      wins: boundedInteger(team.wins, "Wins"),
      draws: boundedInteger(team.draws, "Draws"),
      losses: boundedInteger(team.losses, "Losses"),
      goalsFor: boundedInteger(team.goalsFor, "Goals for"),
      goalsAgainst: boundedInteger(team.goalsAgainst, "Goals against"),
      points: boundedInteger(team.points, "Points"),
      rating: boundedRating(team.rating, "Team rating"),
      ...(team.stage !== undefined ? { stage: requiredText(team.stage, "Competition stage", 100) } : {}),
    };
  });

  const formationSlots = slotsFor(game.formation);
  let competitionTable;
  if (game.competitionTable !== undefined) {
    if (leagueName !== "Champions League" || !Array.isArray(game.competitionTable) || game.competitionTable.length !== 36) {
      throw new PartyGameError(400, "Champions League table data is invalid.");
    }
    const seenClubs = new Set();
    competitionTable = game.competitionTable.map(team => {
      if (!team || typeof team !== "object" || typeof team.isManager !== "boolean" || boundedInteger(team.played, "Games played") !== 8) {
        throw new PartyGameError(400, "Champions League table team data is invalid.");
      }
      const id = requiredText(team.id, "Club ID", 128);
      if (seenClubs.has(id)) throw new PartyGameError(400, "Champions League table data is invalid.");
      seenClubs.add(id);
      return {
        id,
        name: requiredText(team.name, "Team name", 100),
        isManager: team.isManager,
        country: typeof team.country === "string" ? team.country.trim().slice(0, 40) : "",
        played: 8,
        wins: boundedInteger(team.wins, "Wins"),
        draws: boundedInteger(team.draws, "Draws"),
        losses: boundedInteger(team.losses, "Losses"),
        goalsFor: boundedInteger(team.goalsFor, "Goals for"),
        goalsAgainst: boundedInteger(team.goalsAgainst, "Goals against"),
        points: boundedInteger(team.points, "Points"),
      };
    });
    const tableManagers = competitionTable.filter(team => team.isManager).map(team => team.name).sort();
    const savedManagers = game.userTeams.filter(team => team && typeof team.name === "string").map(team => team.name).filter(name => tableManagers.includes(name)).sort();
    if (tableManagers.length !== savedManagers.length || tableManagers.some((name, index) => name !== savedManagers[index])) {
      throw new PartyGameError(400, "Champions League table managers do not match saved teams.");
    }
  }
  const savedMatches = new Set();
  const hasMatchHistory = game.userTeams.some(team => team?.matches !== undefined);
  if (hasMatchHistory && (leagueName !== "Champions League" || game.userTeams.some(team => !Array.isArray(team?.matches)))) {
    throw new PartyGameError(400, "Competition match history is invalid.");
  }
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

    const name = requiredText(team.name, "Manager name", 30);
    let matches;
    if (hasMatchHistory) {
      if (team.matches.length > 32) throw new PartyGameError(400, "Competition match history is invalid.");
      matches = team.matches.map(match => {
        if (!match || typeof match !== "object" || !["qualifier", "league", "knockout"].includes(match.phase) ||
            typeof match.penalties !== "boolean" || (match.winner !== null && !["home", "away"].includes(match.winner))) {
          throw new PartyGameError(400, "Competition match history is invalid.");
        }
        const screen = boundedInteger(match.screen, "Match screen");
        const order = boundedInteger(match.order, "Match order");
        const matchKey = `${screen}:${order}`;
        if (savedMatches.has(matchKey)) throw new PartyGameError(400, "Competition match history is invalid.");
        savedMatches.add(matchKey);
        const side = value => {
          if (!value || typeof value !== "object" || typeof value.isManager !== "boolean") {
            throw new PartyGameError(400, "Competition match team is invalid.");
          }
          return {
            id: requiredText(value.id, "Match team ID", 128),
            name: requiredText(value.name, "Match team name", 100),
            isManager: value.isManager,
            country: typeof value.country === "string" ? value.country.trim().slice(0, 40) : "",
          };
        };
        const home = side(match.home), away = side(match.away);
        if (!(home.isManager && home.name === name) && !(away.isManager && away.name === name)) {
          throw new PartyGameError(400, "Competition match does not include its manager.");
        }
        let aggregate = null;
        if (match.aggregate !== null) {
          if (!match.aggregate || typeof match.aggregate !== "object") throw new PartyGameError(400, "Match aggregate is invalid.");
          aggregate = { home: boundedInteger(match.aggregate.home, "Home aggregate"), away: boundedInteger(match.aggregate.away, "Away aggregate") };
        }
        return {
          screen, order, phase: match.phase, title: requiredText(match.title, "Match round", 100),
          home, away, homeGoals: boundedInteger(match.homeGoals, "Home goals"), awayGoals: boundedInteger(match.awayGoals, "Away goals"),
          aggregate, penalties: match.penalties, winner: match.winner,
        };
      });
    }

    return {
      name,
      country: requiredText(team.country, "Manager country", 40),
      rating: boundedRating(team.rating, "Manager team rating"),
      picks: picks.sort((a, b) => a.slotIndex - b.slotIndex),
      ...(hasMatchHistory ? { matches } : {}),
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

  return { [key]: id, leagueName, season, formation: game.formation, standings, userTeams, competitionTable };
}

function decodeGame(record, mode) {
  try {
    return {
      id: record.id,
      ...(mode === "party" ? { roomCode: record.roomCode } : { draftId: record.draftId }),
      leagueName: record.leagueName,
      season: record.season,
      formation: record.formation,
      completedAt: record.completedAt.toISOString(),
      standings: JSON.parse(record.standings),
      userTeams: JSON.parse(record.userTeams),
      competitionTable: record.competitionTable ? JSON.parse(record.competitionTable) : null,
    };
  } catch {
    throw new PartyGameError(500, "Saved game data could not be read.");
  }
}

function createGameService(prisma, mode) {
  const key = mode === "party" ? "roomCode" : "draftId";
  const table = mode === "party" ? prisma.partyGame : prisma.soloGame;
  async function get(id) {
    if (typeof id !== "string" || !id || id.length > 128) {
      throw new PartyGameError(404, "Recent game not found.");
    }
    const record = await table.findUnique({ where: { id } });
    if (!record) throw new PartyGameError(404, "Recent game not found.");
    return decodeGame(record, mode);
  }

  async function list() {
    const records = await table.findMany({
      orderBy: [{ completedAt: "desc" }, { id: "desc" }],
      take: RECENT_GAME_LIMIT,
      select: {
        id: true,
        [key]: true,
        leagueName: true,
        season: true,
        formation: true,
        userTeams: true,
        standings: true,
        completedAt: true,
      },
    });
    return records.map((record) => {
      let userTeams, standings;
      try {
        userTeams = JSON.parse(record.userTeams);
        standings = JSON.parse(record.standings);
      } catch {
        throw new PartyGameError(500, "Saved game data could not be read.");
      }
      return {
        id: record.id,
        [key]: record[key],
        leagueName: record.leagueName,
        season: record.season,
        formation: record.formation,
        managerNames: userTeams.map((team) => team.name),
        managers: userTeams.map((team) => {
          const index = standings.findIndex((row) => row.isManager && row.name === team.name);
          return {
            name: team.name,
            country: team.country || "",
            rating: team.rating,
            placement: index >= 0 ? index + 1 : null,
            stage: index >= 0 ? standings[index].stage || null : null,
          };
        }),
        completedAt: record.completedAt.toISOString(),
      };
    });
  }

  async function record(gameInput) {
    const game = normalizeGame(gameInput, mode);
    const existing = await table.findUnique({
      where: { [key]: game[key] },
      select: { id: true },
    });
    if (existing) return get(existing.id);

    let created;
    try {
      created = await table.create({
        data: {
          [key]: game[key],
          leagueName: game.leagueName,
          season: game.season,
          formation: game.formation,
          standings: JSON.stringify(game.standings),
          userTeams: JSON.stringify(game.userTeams),
          competitionTable: game.competitionTable ? JSON.stringify(game.competitionTable) : null,
        },
        select: { id: true },
      });
    } catch (error) {
      if (error?.code !== "P2002") throw error;
      const duplicate = await table.findUnique({
        where: { [key]: game[key] },
        select: { id: true },
      });
      if (!duplicate) throw error;
      return get(duplicate.id);
    }
    return get(created.id);
  }

  return { list, get, record };
}

export function createPartyGameService(prisma) {
  return createGameService(prisma, "party");
}

export function createSoloGameService(prisma) {
  return createGameService(prisma, "solo");
}
