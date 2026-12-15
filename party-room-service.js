import { randomBytes, scryptSync, timingSafeEqual, randomUUID } from "node:crypto";
import { eligibleDraftClubs } from "./draft-clubs.js";
import { MAX_PARTY_MEMBERS } from "./party-limits.js";
import { CHAMPIONS_LEAGUE_ID, CHAMPIONS_LEAGUE_SEASON, CHAMPIONS_LEAGUE_DIFFICULTIES, championsLeagueDraftClubs } from "./champions-league-data.js";
import {
  FORMATION_NAMES,
  compatibleSlotIndexes,
  fallbackSlotIndexes,
  slotsFor,
} from "./formation-positions.js";

const ROOM_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_TTL_MS = 8 * 60 * 60 * 1000;
const LEAGUE_MIN_CLUBS = 12;

export class PartyRoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requiredText(value, label, maxLength) {
  if (typeof value !== "string") {
    throw new PartyRoomError(400, `${label} is required.`);
  }

  const text = value.trim();
  if (!text || text.length > maxLength) {
    throw new PartyRoomError(400, `${label} must be 1-${maxLength} characters.`);
  }
  return text;
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

function passwordMatches(password, stored) {
  if (!stored || typeof password !== "string") return false;
  const actual = scryptSync(password, Buffer.from(stored.salt, "hex"), 64);
  return timingSafeEqual(actual, Buffer.from(stored.hash, "hex"));
}

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomBytes(4).readUInt32BE(0) % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function randomItem(items) {
  if (!items.length) throw new PartyRoomError(409, "No available leagues or clubs.");
  return items[randomBytes(4).readUInt32BE(0) % items.length];
}

export function createPartyRoomService(prisma, { chooseClub = randomItem, competition = null } = {}) {
  const rooms = new Map();
  const invitations = new Map();

  function createCode() {
    let code;
    do {
      code = Array.from(
        randomBytes(6),
        (byte) => ROOM_CODE_CHARS[byte % ROOM_CODE_CHARS.length],
      ).join("");
    } while (rooms.has(code));
    return code;
  }

  function getRoom(code) {
    const normalizedCode = String(code || "").toUpperCase();
    const room = rooms.get(normalizedCode);
    if (!room) throw new PartyRoomError(404, "Room not found or no longer available.");
    if (Date.now() - room.lastActivity > ROOM_TTL_MS) {
      rooms.delete(normalizedCode);
      throw new PartyRoomError(404, "Room not found or no longer available.");
    }
    return room;
  }

  function getMember(room, token) {
    const member = room.members.find((item) => item.token === token);
    if (!member) throw new PartyRoomError(403, "Join this room to continue.");
    room.lastActivity = Date.now();
    return member;
  }

  function requireHost(room, member) {
    if (!member.isHost) throw new PartyRoomError(403, "Only the host can do that.");
  }

  async function availableLeagues() {
    const leagues = await prisma.league.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        season: true,
        countryCode: true,
        clubs: {
          where: { players: { some: { overallRating: { not: null } } } },
          orderBy: { name: "asc" },
          select: { id: true, name: true },
        },
      },
    });
    return leagues.filter((league) => league.clubs.length >= LEAGUE_MIN_CLUBS);
  }

  async function leagueOptions() {
    const options = (await availableLeagues()).map(({ id, name, season, countryCode, clubs }) => ({
      id, name, season, countryCode,
      clubCount: clubs.length,
    }));
    if (competition) options.push({
      id: CHAMPIONS_LEAGUE_ID, name: "Champions League", season: CHAMPIONS_LEAGUE_SEASON,
      countryCode: null, clubCount: 73,
    });
    return options;
  }

  async function findLeague(id, leagues) {
    if (competition && id === CHAMPIONS_LEAGUE_ID) return competition();
    return (leagues || await availableLeagues()).find(league => league.id === id);
  }

  function summary(room) {
    const host = room.members.find((member) => member.isHost);
    return {
      code: room.code,
      access: room.access,
      locked: room.access === "private",
      leagueMode: room.leagueMode,
      stage: room.stage,
      hostName: host ? host.name : "Host",
      hostCountry: host ? host.country : "Other",
      memberCount: room.members.length,
      maxMembers: MAX_PARTY_MEMBERS,
      selectedLeague: room.selectedLeague,
    };
  }

  function snapshot(room, memberId) {
    const viewer = room.members.find((member) => member.id === memberId);
    const currentClubId =
      room.rule === 1
        ? room.currentClubByMember[memberId]
        : room.currentClubId;
    const currentClub = room.clubs.find((club) => club.id === currentClubId) || null;
    return {
      ...summary(room),
      revision: room.revision,
      memberId,
      members: room.members.map((member) => ({
        id: member.id,
        name: member.name,
        country: member.country,
        isHost: member.isHost,
        choiceLeagueId: member.choiceLeagueId,
        picks: member.picks,
      })),
      formation: room.formation,
      formationSpinId: room.formationSpinId,
      simulationSeed: room.simulationSeed,
      draftRule: room.rule,
      championsDifficulty: room.championsDifficulty,
      round:
        room.rule === 1
          ? Math.min(viewer.picks.length + 1, 11)
          : room.round,
      currentClub,
      currentTurnMemberId:
        room.rule === 2 ? room.turnOrder[room.pickIndex] || null : null,
      turnOrder: room.rule === 2 ? room.turnOrder : [],
      picks: room.picks,
    };
  }

  function authenticatedRoom(code, token) {
    const room = getRoom(code);
    const member = getMember(room, token);
    return { room, member };
  }

  async function create(body) {
    const name = requiredText(body.name, "Manager name", 15);
    const country = requiredText(body.country, "Country", 40);
    const access = body.access;
    const leagueMode = body.leagueMode;
    if (!["open", "private"].includes(access)) {
      throw new PartyRoomError(400, "Choose an open or private room.");
    }
    if (!["host", "vote", "anarchy"].includes(leagueMode)) {
      throw new PartyRoomError(400, "Choose a league selection mode.");
    }

    let password;
    if (access === "private") {
      password = requiredText(body.password, "Room password", 64);
      if (password.length < 4) {
        throw new PartyRoomError(400, "Room passwords must be at least 4 characters.");
      }
    }

    const host = {
      id: randomUUID(),
      token: randomBytes(32).toString("hex"),
      name,
      country,
      isHost: true,
      choiceLeagueId: null,
      picks: [],
    };
    const room = {
      code: createCode(),
      access,
      password: password ? hashPassword(password) : null,
      leagueMode,
      selectedLeague: null,
      hostId: host.id,
      members: [host],
      stage: "lobby",
      revision: 1,
      lastActivity: Date.now(),
      rule: null,
      formation: null,
      formationSpinId: null,
      simulationSeed: null,
      championsDifficulty: "all",
      round: 0,
      clubs: [],
      currentClubId: null,
      currentClubByMember: {},
      turnOrder: [],
      pickIndex: 0,
      picks: [],
    };
    rooms.set(room.code, room);
    return { room: snapshot(room, host.id), token: host.token };
  }

  function list() {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (now - room.lastActivity > ROOM_TTL_MS) rooms.delete(code);
    }
    return [...rooms.values()]
      .filter((room) => room.stage === "lobby")
      .map(summary)
      .sort((a, b) => a.code.localeCompare(b.code));
  }

  function join(code, body, invited = false) {
    const room = getRoom(code);
    if (room.stage !== "lobby") {
      throw new PartyRoomError(409, "This room is no longer accepting players.");
    }
    if (room.members.length >= MAX_PARTY_MEMBERS) {
      throw new PartyRoomError(409, "This room is full.");
    }
    if (room.access === "private" && !invited && !passwordMatches(body.password, room.password)) {
      throw new PartyRoomError(403, "That room password is incorrect.");
    }

    const member = {
      id: randomUUID(),
      token: randomBytes(32).toString("hex"),
      name: requiredText(body.name, "Manager name", invited ? 24 : 15),
      country: requiredText(body.country, "Country", 40),
      isHost: false,
      choiceLeagueId: null,
      picks: [],
    };
    room.members.push(member);
    room.revision++;
    room.lastActivity = Date.now();
    return { room: snapshot(room, member.id), token: member.token };
  }

  function validInvitations() {
    for (const [id, invitation] of invitations) {
      if (Date.now() >= invitation.expiresAt ||
          rooms.get(invitation.room.code) !== invitation.room ||
          Date.now() - invitation.room.lastActivity > ROOM_TTL_MS ||
          invitation.room.stage !== "lobby") invitations.delete(id);
    }
    return [...invitations.values()];
  }

  function invite(code, token, userId) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "lobby") throw new PartyRoomError(409, "Invitations are only available in the lobby.");
    if (room.members.length >= MAX_PARTY_MEMBERS) throw new PartyRoomError(409, "This room is full.");
    const existing = validInvitations().find(item => item.room === room && item.userId === userId);
    if (existing && Date.now() - existing.createdAt < 30000) {
      throw new PartyRoomError(429, "Please wait before inviting this user again.");
    }
    if (existing) invitations.delete(existing.id);
    const createdAt = Date.now();
    const invitation = { id: randomUUID(), room, userId, hostName: member.name, createdAt, expiresAt: createdAt + ROOM_TTL_MS };
    invitations.set(invitation.id, invitation);
    return { id: invitation.id, roomCode: room.code, hostName: member.name };
  }

  function listInvitations(userId) {
    return validInvitations().filter(item => item.userId === userId).map(item => ({
      id: item.id, roomCode: item.room.code, hostName: item.hostName,
    }));
  }

  function acceptInvitation(id, user) {
    const invitation = validInvitations().find(item => item.id === id && item.userId === user.id);
    if (!invitation) throw new PartyRoomError(404, "This invitation is unavailable or belongs to another account.");
    const result = join(invitation.room.code, { name: user.username, country: user.country || "Other" }, true);
    invitations.delete(id);
    return result;
  }

  function get(code, token) {
    const { room, member } = authenticatedRoom(code, token);
    return snapshot(room, member.id);
  }

  async function setLeague(code, token, leagueId) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "lobby" || room.leagueMode !== "host") {
      throw new PartyRoomError(409, "The host league cannot be changed now.");
    }
    const league = await findLeague(leagueId);
    if (room.stage !== "lobby" || room.leagueMode !== "host") {
      throw new PartyRoomError(409, "The host league cannot be changed now.");
    }
    if (!league) throw new PartyRoomError(400, "Choose a league with at least 12 active clubs.");
    room.selectedLeague = {
      id: league.id,
      name: league.name,
      season: league.season,
      countryCode: league.countryCode,
    };
    room.revision++;
    return snapshot(room, member.id);
  }

  async function chooseLeague(code, token, leagueId) {
    const { room, member } = authenticatedRoom(code, token);
    if (room.stage !== "lobby" || room.leagueMode !== "vote") {
      throw new PartyRoomError(409, "League choices are not open.");
    }
    const league = await findLeague(leagueId);
    if (room.stage !== "lobby" || room.leagueMode !== "vote") {
      throw new PartyRoomError(409, "League choices are not open.");
    }
    if (!league) throw new PartyRoomError(400, "Choose a league with at least 12 active clubs.");
    member.choiceLeagueId = league.id;
    room.revision++;
    return snapshot(room, member.id);
  }

  function setChampionsDifficulty(code, token, difficulty) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "lobby" || !CHAMPIONS_LEAGUE_DIFFICULTIES.includes(difficulty)) {
      throw new PartyRoomError(400, "Choose a valid Champions League draft difficulty in the lobby.");
    }
    room.championsDifficulty = difficulty;
    room.revision++;
    return snapshot(room, member.id);
  }

  async function start(code, token) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "lobby") throw new PartyRoomError(409, "This room has already started.");

    const leagues = await availableLeagues();
    const options = leagues.map(league => ({ id: league.id }));
    if (competition) options.push({ id: CHAMPIONS_LEAGUE_ID });
    if (room.stage !== "lobby") throw new PartyRoomError(409, "This room has already started.");
    if (!options.length) throw new PartyRoomError(409, "No leagues have enough active clubs.");
    if (room.leagueMode === "host") {
      if (!room.selectedLeague) throw new PartyRoomError(409, "The host must choose a league first.");
    } else if (room.leagueMode === "vote") {
      if (room.members.some((item) => !item.choiceLeagueId)) {
        throw new PartyRoomError(409, "Everyone must choose a league before the host starts.");
      }
      const selectedId = randomItem(room.members.map((item) => item.choiceLeagueId));
      const selected = await findLeague(selectedId, leagues);
      if (room.stage !== "lobby") throw new PartyRoomError(409, "This room has already started.");
      if (room.members.some((item) => !item.choiceLeagueId) ||
          !room.members.some((item) => item.choiceLeagueId === selectedId)) {
        throw new PartyRoomError(409, "League choices changed. Start the room again.");
      }
      if (!selected) throw new PartyRoomError(409, "A voted league is no longer available.");
      room.selectedLeague = {
        id: selected.id,
        name: selected.name,
        season: selected.season,
        countryCode: selected.countryCode,
      };
    } else {
      const selected = await findLeague(randomItem(options).id, leagues);
      if (room.stage !== "lobby") throw new PartyRoomError(409, "This room has already started.");
      room.selectedLeague = {
        id: selected.id,
        name: selected.name,
        season: selected.season,
        countryCode: selected.countryCode,
      };
    }

    room.stage = "rules";
    validInvitations();
    room.revision++;
    return snapshot(room, member.id);
  }

  function returnToLobby(code, token) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "rules") {
      throw new PartyRoomError(409, "The room can only return to the lobby from draft rules.");
    }
    room.stage = "lobby";
    room.revision++;
    return snapshot(room, member.id);
  }

  function setRule(code, token, rule) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "rules" || ![1, 2].includes(rule)) {
      throw new PartyRoomError(409, "Choose a valid draft rule.");
    }
    room.rule = rule;
    room.stage = "formation";
    room.revision++;
    return snapshot(room, member.id);
  }

  function spinFormation(code, token) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (room.stage !== "formation") {
      throw new PartyRoomError(409, "The formation carousel is not active.");
    }
    if (!room.formation) {
      room.formation = randomItem(FORMATION_NAMES);
      room.formationSpinId = randomUUID();
      room.revision++;
    }
    return snapshot(room, member.id);
  }

  async function setFormation(code, token, formation) {
    const { room, member } = authenticatedRoom(code, token);
    requireHost(room, member);
    if (
      room.stage !== "formation" ||
      !FORMATION_NAMES.includes(formation) ||
      room.formation !== formation ||
      !room.formationSpinId
    ) {
      throw new PartyRoomError(409, "Choose a valid formation.");
    }

    const league = await findLeague(room.selectedLeague.id);
    if (
      room.stage !== "formation" ||
      room.formation !== formation ||
      !room.formationSpinId
    ) {
      throw new PartyRoomError(409, "Choose a valid formation.");
    }
    if (!league || league.clubs.length < 11) {
      throw new PartyRoomError(409, "The selected league no longer has enough active clubs.");
    }
    room.clubs = league.id === CHAMPIONS_LEAGUE_ID
      ? championsLeagueDraftClubs(league, room.championsDifficulty)
      : league.clubs;
    if (room.clubs.length < 11) throw new PartyRoomError(409, "The selected draft pool no longer has enough active clubs.");
    room.formation = formation;
    room.round = 1;
    room.picks = [];
    room.members.forEach((item) => {
      item.picks = [];
    });
    prepareRound(room);
    room.stage = "draft";
    room.revision++;
    return snapshot(room, member.id);
  }

  function prepareRound(room) {
    room.pickIndex = 0;
    if (room.rule === 1) {
      room.currentClubByMember = Object.fromEntries(
        room.members.map((member) => [member.id, selectClub(room, member.picks.map((pick) => pick.clubId)).id]),
      );
      room.currentClubId = null;
      room.turnOrder = [];
    } else {
      const offered = [...new Map(room.picks.map((pick) => [pick.round, pick.clubId])).values()];
      room.currentClubId = selectClub(room, offered).id;
      room.currentClubByMember = {};
      room.turnOrder = shuffle(room.members.map((member) => member.id));
    }
  }

  function selectClub(room, offeredClubIds) {
    const available = eligibleDraftClubs(room.clubs, offeredClubIds);
    if (!available.length) throw new PartyRoomError(409, "No clubs remain available for this draft.");
    return chooseClub(available);
  }

  function advanceRound(room) {
    if (room.round >= 11) {
      completeDraft(room);
      room.currentClubId = null;
      room.currentClubByMember = {};
      room.turnOrder = [];
      return;
    }
    room.round++;
    prepareRound(room);
  }

  function completeDraft(room) {
    room.stage = "complete";
    room.simulationSeed = randomUUID();
  }

  async function pick(code, token, playerId, slotIndex, acceptOutOfPosition = false) {
    const { room, member } = authenticatedRoom(code, token);
    if (room.stage !== "draft") throw new PartyRoomError(409, "The draft is not active.");
    if (
      room.rule === 2 &&
      room.turnOrder[room.pickIndex] !== member.id
    ) {
      throw new PartyRoomError(409, "It is not your turn to pick.");
    }
    const round = room.rule === 1 ? member.picks.length + 1 : room.round;
    if (round > 11 || (room.rule === 2 && member.picks.length >= room.round)) {
      throw new PartyRoomError(409, "You have already picked this round.");
    }

    const clubId =
      room.rule === 1
        ? room.currentClubByMember[member.id]
        : room.currentClubId;
    const player = await prisma.player.findFirst({
      where: { id: playerId, clubId, overallRating: { not: null } },
      select: {
        id: true,
        name: true,
        nationalityCode: true,
        position: true,
        overallRating: true,
        clubId: true,
      },
    });
    if (room.stage !== "draft") throw new PartyRoomError(409, "The draft is not active.");
    if (room.rule === 2 && room.turnOrder[room.pickIndex] !== member.id) {
      throw new PartyRoomError(409, "It is not your turn to pick.");
    }
    const currentRound = room.rule === 1 ? member.picks.length + 1 : room.round;
    if (currentRound !== round) {
      throw new PartyRoomError(409, "Your draft advanced. Refresh your room.");
    }
    if (round > 11 || (room.rule === 2 && member.picks.length >= room.round)) {
      throw new PartyRoomError(409, "You have already picked this round.");
    }
    if (!player) throw new PartyRoomError(400, "That player is not available from this club.");
    const activeClubId =
      room.rule === 1
        ? room.currentClubByMember[member.id]
        : room.currentClubId;
    if (activeClubId !== clubId) {
      throw new PartyRoomError(409, "The draft round changed. Refresh your room.");
    }
    const alreadyPicked =
      room.rule === 2
        ? room.picks.some((item) => item.playerId === player.id)
        : member.picks.some((item) => item.playerId === player.id);
    if (alreadyPicked) {
      throw new PartyRoomError(409, "That player has already been picked.");
    }

    const formationSlots = slotsFor(room.formation);
    const occupied = new Set(member.picks.map((item) => item.slotIndex));
    if (!Number.isInteger(slotIndex)) {
      throw new PartyRoomError(400, "Choose an open position for this player.");
    }
    if (!formationSlots[slotIndex] || occupied.has(slotIndex)) {
      throw new PartyRoomError(400, "That position is not open.");
    }
    let ratingPenalty = 0;
    if (!compatibleSlotIndexes(formationSlots, player.position, occupied).includes(slotIndex)) {
      if (acceptOutOfPosition !== true) {
        throw new PartyRoomError(400, "Confirm the out-of-position rating penalty to continue.");
      }
      if (!fallbackSlotIndexes(formationSlots, player.position, occupied).includes(slotIndex)) {
        throw new PartyRoomError(400, "That player cannot fill that position.");
      }
      ratingPenalty = 10;
    }

    const slot = formationSlots[slotIndex];
    const pick = {
      playerId: player.id,
      name: player.name,
      nationalityCode: player.nationalityCode,
      position: player.position,
      overallRating: player.overallRating,
      ratingPenalty,
      clubId: player.clubId,
      slotIndex,
      slotPosition: slot.pos,
      round,
    };
    member.picks.push(pick);
    room.picks.push({ ...pick, memberId: member.id });

    if (room.rule === 1) {
      if (member.picks.length >= 11) {
        room.currentClubByMember[member.id] = null;
      } else {
        room.currentClubByMember[member.id] = selectClub(room, member.picks.map((pick) => pick.clubId)).id;
      }
      if (room.members.every((item) => item.picks.length >= 11)) {
        completeDraft(room);
        room.currentClubByMember = {};
      }
    } else {
      room.pickIndex++;
      if (room.pickIndex >= room.turnOrder.length) advanceRound(room);
    }
    room.revision++;
    return snapshot(room, member.id);
  }

  function leave(code, token) {
    const { room, member } = authenticatedRoom(code, token);
    if (member.isHost || room.stage === "draft") {
      rooms.delete(room.code);
      return { closed: true };
    }
    room.members = room.members.filter((item) => item.id !== member.id);
    room.revision++;
    return { closed: false, room: summary(room) };
  }

  return {
    list,
    leagueOptions,
    create,
    join,
    invite,
    listInvitations,
    acceptInvitation,
    get,
    setLeague,
    chooseLeague,
    setChampionsDifficulty,
    start,
    returnToLobby,
    setRule,
    spinFormation,
    setFormation,
    pick,
    leave,
  };
}
