import assert from "node:assert/strict";
import test from "node:test";
import { createPartyRoomService } from "../party-room-service.js";
import { createPartySimulationRandom } from "../party-simulation-random.js";
import {
  fallbackSlotIndexes,
  POSITION_COORDINATES,
  positionCodes,
  slotsFor,
} from "../formation-positions.js";

const positions = [
  "LW", "ST", "ST", "RW", "CM", "CM", "CM", "CDM", "CDM",
  "LB", "CB", "CB", "CB", "RB", "GK", "LM", "RM", "LWB", "RWB",
];
const leagues = ["league-a", "league-b"].map((id) => ({
  id,
  name: id,
  season: "2026/2027",
  countryCode: "se",
  clubs: Array.from({ length: 12 }, (_, index) => ({
    id: `${id}-club-${index}`,
    name: `Club ${index}`,
  })),
}));
const players = leagues.flatMap((league) =>
  league.clubs.flatMap((club) =>
    positions.map((position, index) => ({
      id: `${club.id}-player-${index}`,
      name: `Player ${index}`,
      nationalityCode: "se",
      position,
      overallRating: 70 + index,
      clubId: club.id,
    })),
  ),
);
const prisma = {
  league: { findMany: async () => leagues },
  player: {
    findFirst: async ({ where }) =>
      players.find((player) => player.id === where.id && player.clubId === where.clubId) || null,
  },
};

function playerForOpenSlot(snapshot, member, availablePlayers = players) {
  const occupied = new Set(member.picks.map((pick) => pick.slotIndex));
  const taken = new Set(
    (snapshot.draftRule === 2 ? snapshot.picks : member.picks).map((pick) => pick.playerId),
  );
  if (!snapshot.currentClub) return null;
  for (const [index, slot] of slotsFor(snapshot.formation).entries()) {
    if (occupied.has(index)) continue;
    const player = availablePlayers.find(
      (item) =>
        item.clubId === snapshot.currentClub.id &&
        positionCodes(item.position).includes(slot.pos) &&
        !taken.has(item.id),
    );
    if (player) return { player, slotIndex: index };
  }
  return null;
}

function playerForFallbackSlot(snapshot, member, availablePlayers = players) {
  const occupied = new Set(member.picks.map((pick) => pick.slotIndex));
  const taken = new Set(
    (snapshot.draftRule === 2 ? snapshot.picks : member.picks).map((pick) => pick.playerId),
  );
  const formation = slotsFor(snapshot.formation);
  for (const player of availablePlayers) {
    if (player.clubId !== snapshot.currentClub.id || taken.has(player.id)) continue;
    const slotIndex = fallbackSlotIndexes(formation, player.position, occupied)[0];
    if (slotIndex !== undefined) return { player, slotIndex, outOfPosition: true };
  }
  return null;
}

test("private invitations are host-only, account-bound and single-use", async () => {
  const rooms = createPartyRoomService(prisma);
  const host = await rooms.create({ name: "Host", country: "Sweden", access: "private", password: "secret", leagueMode: "host" });
  const code = host.room.code;
  const guest = rooms.join(code, { name: "Guest", country: "Sweden", password: "secret" });
  assert.throws(() => rooms.invite(code, guest.token, "recipient"), { status: 403 });
  const invite = rooms.invite(code, host.token, "recipient");
  assert.equal(rooms.listInvitations("other").length, 0);
  assert.equal(rooms.listInvitations("recipient")[0].id, invite.id);
  assert.throws(() => rooms.acceptInvitation(invite.id, { id: "other", username: "Other" }), { status: 404 });
  assert.throws(() => rooms.join(code, { name: "Stranger", country: "Sweden" }), { status: 403 });
  const accepted = rooms.acceptInvitation(invite.id, { id: "recipient", username: "LongRegisteredUsername", country: "Norway" });
  assert.equal(accepted.room.members.at(-1).name, "LongRegisteredUsername");
  assert.equal(rooms.listInvitations("recipient").length, 0);
  assert.throws(() => rooms.acceptInvitation(invite.id, { id: "recipient", username: "Recipient" }), { status: 404 });
});

test("invitations expire when a room starts or closes", async () => {
  const rooms = createPartyRoomService(prisma);
  const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "host" });
  const invite = rooms.invite(host.room.code, host.token, "recipient");
  assert.throws(() => rooms.invite(host.room.code, host.token, "recipient"), { status: 429 });
  await rooms.setLeague(host.room.code, host.token, "league-a");
  await rooms.start(host.room.code, host.token);
  rooms.returnToLobby(host.room.code, host.token);
  assert.throws(() => rooms.acceptInvitation(invite.id, { id: "recipient", username: "Recipient" }), { status: 404 });
  const next = rooms.invite(host.room.code, host.token, "recipient");
  rooms.leave(host.room.code, host.token);
  assert.throws(() => rooms.acceptInvitation(next.id, { id: "recipient", username: "Recipient" }), { status: 404 });
});

test("a full room rejects invitations and preserves an existing invitation", async () => {
  const rooms = createPartyRoomService(prisma);
  const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "vote" });
  const invite = rooms.invite(host.room.code, host.token, "recipient");
  const members = Array.from({ length: 7 }, (_, index) =>
    rooms.join(host.room.code, { name: `Guest${index}`, country: "Sweden" }));
  assert.throws(() => rooms.acceptInvitation(invite.id, { id: "recipient", username: "Recipient" }), { status: 409 });
  assert.throws(() => rooms.invite(host.room.code, host.token, "other"), { status: 409 });
  rooms.leave(host.room.code, members[0].token);
  assert.equal(rooms.acceptInvitation(invite.id, { id: "recipient", username: "Recipient" }).room.memberCount, 8);
});

test("formation slots use position-specific coordinates and center duplicate roles", () => {
  const formation = slotsFor("3-5-2");
  const coordinatesFor = (position) =>
    formation
      .filter((slot) => slot.pos === position)
      .map((slot) => [slot.x, slot.y]);

  assert.deepEqual(coordinatesFor("LWB"), [[10, 66]]);
  assert.deepEqual(coordinatesFor("RWB"), [[90, 66]]);
  assert.deepEqual(coordinatesFor("CM"), [[40, 44], [50, 44], [60, 44]]);
  assert.deepEqual(coordinatesFor("CB"), [[40, 75], [50, 75], [60, 75]]);
  assert.deepEqual(POSITION_COORDINATES.CF, { x: 50, y: 19 });
  assert.deepEqual(POSITION_COORDINATES.LF, { x: 25, y: 19 });
  assert.deepEqual(POSITION_COORDINATES.RF, { x: 75, y: 19 });
  assert.deepEqual(POSITION_COORDINATES.CAM, { x: 50, y: 31 });
  assert.deepEqual(POSITION_COORDINATES.CDM, { x: 50, y: 61 });
});

test("the 4-3-1-2 formation has eleven slots and uses its central diamond", () => {
  const formation = slotsFor("4-3-1-2");
  assert.equal(formation.length, 11);
  assert.deepEqual(
    formation.filter((slot) => slot.pos === "ST").map((slot) => [slot.x, slot.y]),
    [[45, 10], [55, 10]],
  );
  assert.deepEqual(
    formation.filter((slot) => slot.pos === "CAM").map((slot) => [slot.x, slot.y]),
    [[50, 31]],
  );
  assert.deepEqual(
    formation.filter((slot) => slot.pos === "CDM").map((slot) => [slot.x, slot.y]),
    [[50, 61]],
  );
});

test("a host can start a selected league without waiting for another member", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "open",
    leagueMode: "host",
  });

  await rooms.setLeague(created.room.code, created.token, "league-a");
  const started = await rooms.start(created.room.code, created.token);

  assert.equal(started.stage, "rules");
  assert.equal(started.selectedLeague.id, "league-a");
});

test("a host can return from draft rules to the lobby", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "open",
    leagueMode: "host",
  });

  await rooms.setLeague(created.room.code, created.token, "league-a");
  await rooms.start(created.room.code, created.token);
  const returned = rooms.returnToLobby(created.room.code, created.token);

  assert.equal(returned.stage, "lobby");
  assert.equal(returned.selectedLeague.id, "league-a");
  assert.throws(() => rooms.returnToLobby(created.room.code, "invalid"), { status: 403 });
});

test("a lobby accepts eight managers, rejects a ninth, and reopens when one leaves", async () => {
  const rooms = createPartyRoomService(prisma);
  const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "vote" });
  const code = host.room.code;
  const participants = [host];
  for (let index = 1; index < 8; index++) {
    participants.push(rooms.join(code, { name: `Guest ${index}`, country: "Sweden" }));
  }
  assert.equal(rooms.list()[0].memberCount, 8);
  assert.equal(rooms.list()[0].maxMembers, 8);
  assert.throws(() => rooms.join(code, { name: "Ninth", country: "Sweden" }), {
    status: 409, message: "This room is full."
  });
  rooms.leave(code, participants.pop().token);
  participants.push(rooms.join(code, { name: "Replacement", country: "Sweden" }));
  for (const participant of participants.slice(0, 7)) {
    await rooms.chooseLeague(code, participant.token, "league-a");
  }
  await assert.rejects(rooms.start(code, host.token), { status: 409 });
  await rooms.chooseLeague(code, participants[7].token, "league-a");
  const started = await rooms.start(code, host.token);
  assert.equal(started.stage, "rules");
  assert.equal(started.members.length, 8);
});

test("eight managers can complete both draft modes", async () => {
  const largeRosters = players.flatMap(player => Array.from({ length: 8 }, (_, index) => ({
    ...player, id: `${player.id}-copy-${index}`
  })));
  const draftPrisma = {
    ...prisma,
    player: {
      findFirst: async ({ where }) =>
        largeRosters.find(player => player.id === where.id && player.clubId === where.clubId) || null
    }
  };
  for (const rule of [1, 2]) {
    const rooms = createPartyRoomService(draftPrisma, { chooseClub: clubs => clubs[0] });
    const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "host" });
    const code = host.room.code;
    const participants = [host];
    for (let index = 1; index < 8; index++) {
      participants.push(rooms.join(code, { name: `Guest ${index}`, country: "Sweden" }));
    }
    const tokens = new Map(participants.map(participant => [participant.room.memberId, participant.token]));
    await rooms.setLeague(code, host.token, "league-a");
    await rooms.start(code, host.token);
    rooms.setRule(code, host.token, rule);
    const spin = rooms.spinFormation(code, host.token);
    let room = await rooms.setFormation(code, host.token, spin.formation);
    let pickCount = 0;
    while (room.stage === "draft") {
      const member = rule === 2
        ? room.members.find(item => item.id === room.currentTurnMemberId)
        : room.members.find(item => item.picks.length < 11);
      const token = tokens.get(member.id);
      const snapshot = rooms.get(code, token);
      const memberState = snapshot.members.find(item => item.id === member.id);
      const choice = playerForOpenSlot(snapshot, memberState, largeRosters) ||
        playerForFallbackSlot(snapshot, memberState, largeRosters);
      assert.ok(choice, `rule ${rule}: no choice for ${member.name}`);
      room = await rooms.pick(code, token, choice.player.id, choice.slotIndex, choice.outOfPosition);
      assert.ok(++pickCount <= 88);
    }
    assert.equal(pickCount, 88);
    assert.ok(room.simulationSeed);
    for (const participant of participants) {
      const snapshot = rooms.get(code, participant.token);
      assert.equal(snapshot.simulationSeed, room.simulationSeed);
      assert.equal(snapshot.members.find(item => item.id === participant.room.memberId).picks.length, 11);
    }
  }
});

test("leaving during the draft disbands the room for all members", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "open",
    leagueMode: "host",
  });
  const guest = rooms.join(created.room.code, { name: "Guest", country: "England" });
  await rooms.setLeague(created.room.code, created.token, "league-a");
  await rooms.start(created.room.code, created.token);
  rooms.setRule(created.room.code, created.token, 1);
  const spin = rooms.spinFormation(created.room.code, created.token);
  await rooms.setFormation(created.room.code, created.token, spin.formation);

  assert.deepEqual(rooms.leave(created.room.code, guest.token), { closed: true });
  assert.throws(() => rooms.get(created.room.code, created.token), { status: 404 });
  assert.throws(() => rooms.get(created.room.code, guest.token), { status: 404 });
});

test("random-club picks advance independently for each member", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "open",
    leagueMode: "host",
  });
  rooms.join(created.room.code, { name: "Guest", country: "England" });
  await rooms.setLeague(created.room.code, created.token, "league-a");
  await rooms.start(created.room.code, created.token);
  rooms.setRule(created.room.code, created.token, 1);
  const spin = rooms.spinFormation(created.room.code, created.token);
  const draft = await rooms.setFormation(created.room.code, created.token, spin.formation);
  const hostAtStart = draft.members.find((member) => member.id === draft.memberId);
  const firstChoice = playerForOpenSlot(draft, hostAtStart);
  const firstPlayer = firstChoice.player;

  const afterFirstPick = await rooms.pick(
    created.room.code,
    created.token,
    firstPlayer.id,
    firstChoice.slotIndex,
  );
  assert.equal(afterFirstPick.round, 2);
  assert.equal(
    afterFirstPick.picks.find((pick) => pick.playerId === firstPlayer.id).nationalityCode,
    firstPlayer.nationalityCode,
  );
  assert.equal(afterFirstPick.members.find((member) => member.id === draft.memberId).picks.length, 1);
  assert.equal(afterFirstPick.members.find((member) => member.id !== draft.memberId).picks.length, 0);

  const hostAfterFirstPick = afterFirstPick.members.find((member) => member.id === draft.memberId);
  const nextChoice = playerForOpenSlot(afterFirstPick, hostAfterFirstPick);
  const afterSecondPick = await rooms.pick(
    created.room.code,
    created.token,
    nextChoice.player.id,
    nextChoice.slotIndex,
  );
  assert.equal(afterSecondPick.round, 3);
  const hostPicks = afterSecondPick.members.find((member) => member.id === draft.memberId).picks;
  assert.equal(hostPicks.length, 2);
  assert.equal(hostPicks[0].slotPosition, slotsFor(draft.formation)[hostPicks[0].slotIndex].pos);
  assert.equal(hostPicks[1].slotPosition, slotsFor(draft.formation)[hostPicks[1].slotIndex].pos);
  assert.notEqual(hostPicks[0].slotIndex, hostPicks[1].slotIndex);
  assert.equal(afterSecondPick.members.find((member) => member.id !== draft.memberId).picks.length, 0);
});

test("party club offers are capped per manager or per shared round", async () => {
  for (const rule of [1, 2]) {
    const rooms = createPartyRoomService(prisma, { chooseClub: clubs => clubs[0] });
    const host = await rooms.create({ name: "Host", country: "Sweden", access: "open", leagueMode: "host" });
    const guest = rooms.join(host.room.code, { name: "Guest", country: "England" });
    await rooms.setLeague(host.room.code, host.token, "league-a");
    await rooms.start(host.room.code, host.token);
    rooms.setRule(host.room.code, host.token, rule);
    const spin = rooms.spinFormation(host.room.code, host.token);
    await rooms.setFormation(host.room.code, host.token, spin.formation);
    const offers = { [host.room.memberId]: [], [guest.room.memberId]: [] };
    let room = rooms.get(host.room.code, host.token);
    while (room.stage === "draft") {
      const member = rule === 2
        ? room.members.find(item => item.id === room.currentTurnMemberId)
        : room.members.find(item => item.picks.length < 11);
      const token = member.id === host.room.memberId ? host.token : guest.token;
      const snapshot = rooms.get(host.room.code, token);
      const memberState = snapshot.members.find(item => item.id === snapshot.memberId);
      offers[member.id].push(snapshot.currentClub.id);
      const choice = playerForOpenSlot(snapshot, memberState) || playerForFallbackSlot(snapshot, memberState);
      assert.ok(choice);
      room = await rooms.pick(host.room.code, token, choice.player.id, choice.slotIndex, choice.outOfPosition);
    }
    const expected = Array.from({ length: 11 }, (_, i) => `league-a-club-${Math.floor(i / 2)}`);
    assert.deepEqual(offers[host.room.memberId], expected);
    assert.deepEqual(offers[guest.room.memberId], expected);
  }
});

test("party picks use the selected compatible position", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "open",
    leagueMode: "host",
  });
  await rooms.setLeague(created.room.code, created.token, "league-a");
  await rooms.start(created.room.code, created.token);
  rooms.setRule(created.room.code, created.token, 1);
  const spin = rooms.spinFormation(created.room.code, created.token);
  const draft = await rooms.setFormation(created.room.code, created.token, spin.formation);

  const formationSlots = slotsFor(draft.formation);
  const repeatedPosition = formationSlots.find(
    (slot) => formationSlots.filter((candidate) => candidate.pos === slot.pos).length > 1,
  ).pos;
  const selectedSlotIndex = formationSlots.findIndex(
    (slot, index) =>
      slot.pos === repeatedPosition &&
      formationSlots.findIndex((candidate) => candidate.pos === repeatedPosition) !== index,
  );
  const incompatibleSlotIndex = formationSlots.findIndex(
    (slot) => slot.pos !== repeatedPosition,
  );
  const player = players.find(
    (item) => item.clubId === draft.currentClub.id && item.position === repeatedPosition,
  );
  assert.ok(player);
  assert.notEqual(selectedSlotIndex, -1);
  assert.notEqual(incompatibleSlotIndex, -1);

  await assert.rejects(rooms.pick(created.room.code, created.token, player.id), { status: 400 });
  await assert.rejects(
    rooms.pick(created.room.code, created.token, player.id, incompatibleSlotIndex),
    { status: 400 },
  );

  const afterPick = await rooms.pick(
    created.room.code,
    created.token,
    player.id,
    selectedSlotIndex,
  );
  const picked = afterPick.members.find((member) => member.id === afterPick.memberId).picks[0];
  assert.equal(picked.slotIndex, selectedSlotIndex);
  assert.equal(picked.slotPosition, repeatedPosition);
});

test("party out-of-position picks require confirmation and reduce rating by 10", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "open",
    leagueMode: "host",
  });
  await rooms.setLeague(created.room.code, created.token, "league-a");
  await rooms.start(created.room.code, created.token);
  rooms.setRule(created.room.code, created.token, 1);
  const spin = rooms.spinFormation(created.room.code, created.token);
  const draft = await rooms.setFormation(created.room.code, created.token, spin.formation);
  const formationSlots = slotsFor(draft.formation);
  const currentClubPlayers = players.filter((player) => player.clubId === draft.currentClub.id);
  const fieldFallback = currentClubPlayers
    .map((player) => ({
      player,
      slotIndex: fallbackSlotIndexes(formationSlots, player.position).find(
        (index) => formationSlots[index].pos !== "GK",
      ),
    }))
    .find((choice) => choice.slotIndex !== undefined);
  assert.ok(fieldFallback);

  await assert.rejects(
    rooms.pick(
      created.room.code,
      created.token,
      fieldFallback.player.id,
      fieldFallback.slotIndex,
    ),
    { status: 400 },
  );
  const afterFieldPick = await rooms.pick(
    created.room.code,
    created.token,
    fieldFallback.player.id,
    fieldFallback.slotIndex,
    true,
  );
  const fieldPick = afterFieldPick.members.find(
    (member) => member.id === afterFieldPick.memberId,
  ).picks[0];
  assert.equal(fieldPick.ratingPenalty, 10);
  assert.equal(fieldPick.slotPosition, formationSlots[fieldFallback.slotIndex].pos);

  const goalkeeperSlotIndex = formationSlots.findIndex((slot) => slot.pos === "GK");
  const goalkeeperFallback = players.find(
    (player) =>
      player.clubId === afterFieldPick.currentClub.id &&
      player.position !== "GK",
  );
  assert.notEqual(goalkeeperSlotIndex, -1);
  assert.ok(goalkeeperFallback);
  const afterGoalkeeperPick = await rooms.pick(
    created.room.code,
    created.token,
    goalkeeperFallback.id,
    goalkeeperSlotIndex,
    true,
  );
  const goalkeeperPick = afterGoalkeeperPick.members.find(
    (member) => member.id === afterGoalkeeperPick.memberId,
  ).picks[1];
  assert.equal(goalkeeperPick.slotPosition, "GK");
  assert.equal(goalkeeperPick.ratingPenalty, 10);
});

test("completed party drafts expose one shared simulation seed", async () => {
  for (const ruleNumber of [1, 2]) {
    const rooms = createPartyRoomService(prisma);
    const created = await rooms.create({
      name: "Host",
      country: "Sweden",
      access: "open",
      leagueMode: "host",
    });
    const guest =
      ruleNumber === 1
        ? rooms.join(created.room.code, { name: "Guest", country: "England" })
        : null;
    await rooms.setLeague(created.room.code, created.token, "league-a");
    await rooms.start(created.room.code, created.token);
    rooms.setRule(created.room.code, created.token, ruleNumber);
    const spin = rooms.spinFormation(created.room.code, created.token);
    await rooms.setFormation(created.room.code, created.token, spin.formation);

    let completed = rooms.get(created.room.code, created.token);
    while (completed.stage === "draft") {
      const member =
        ruleNumber === 2
          ? completed.members.find((item) => item.id === completed.currentTurnMemberId)
          : completed.members.find((item) => item.picks.length < 11);
      const token = member.id === created.room.memberId ? created.token : guest.token;
      const memberSnapshot = rooms.get(created.room.code, token);
      const memberState = memberSnapshot.members.find((item) => item.id === memberSnapshot.memberId);
      const choice = playerForOpenSlot(memberSnapshot, memberState) || playerForFallbackSlot(memberSnapshot, memberState);
      assert.ok(choice);
      completed = await rooms.pick(
        created.room.code,
        token,
        choice.player.id,
        choice.slotIndex,
        choice.outOfPosition,
      );
    }

    assert.equal(completed.stage, "complete");
    assert.ok(completed.simulationSeed);
    assert.equal(rooms.get(created.room.code, created.token).simulationSeed, completed.simulationSeed);
    if (guest) {
      assert.equal(rooms.get(created.room.code, guest.token).simulationSeed, completed.simulationSeed);
    }
  }
});

test("legacy party snapshots derive the same simulation random stream for every member", () => {
  const room = {
    code: "ABC123",
    selectedLeague: { id: "league-a" },
    formation: "4-3-3",
    draftRule: 1,
    members: [
      {
        id: "host",
        name: "Host",
        picks: [{ playerId: "player-1", slotIndex: 0, slotPosition: "LW", position: "LW", overallRating: 80, clubId: "club-1" }],
      },
      {
        id: "guest",
        name: "Guest",
        picks: [{ playerId: "player-2", slotIndex: 0, slotPosition: "LW", position: "LW", overallRating: 75, clubId: "club-2" }],
      },
    ],
  };
  const hostSnapshot = { ...room, memberId: "host" };
  const guestSnapshot = { ...room, memberId: "guest" };
  const hostRandom = createPartySimulationRandom(hostSnapshot);
  const guestRandom = createPartySimulationRandom(guestSnapshot);

  assert.deepEqual(
    Array.from({ length: 10 }, () => hostRandom()),
    Array.from({ length: 10 }, () => guestRandom()),
  );
});

test("private rooms require a password and voted leagues wait for everyone", async () => {
  const rooms = createPartyRoomService(prisma);
  const created = await rooms.create({
    name: "Host",
    country: "Sweden",
    access: "private",
    password: "passphrase",
    leagueMode: "vote",
  });

  assert.equal(rooms.list()[0].locked, true);
  assert.throws(
    () => rooms.join(created.room.code, { name: "Guest", country: "England", password: "wrong" }),
    { status: 403 },
  );
  const guest = rooms.join(created.room.code, {
    name: "Guest",
    country: "England",
    password: "passphrase",
  });

  await assert.rejects(rooms.start(created.room.code, created.token), { status: 409 });
  await rooms.chooseLeague(created.room.code, created.token, "league-a");
  await rooms.chooseLeague(created.room.code, guest.token, "league-b");
  const started = await rooms.start(created.room.code, created.token);
  assert.ok(["league-a", "league-b"].includes(started.selectedLeague.id));

  const rule = rooms.setRule(created.room.code, created.token, 2);
  assert.equal(rule.stage, "formation");
  const spin = rooms.spinFormation(created.room.code, created.token);
  const guestSpin = rooms.get(created.room.code, guest.token);
  assert.equal(spin.stage, "formation");
  assert.ok(spin.formationSpinId);
  assert.equal(guestSpin.formation, spin.formation);
  assert.equal(guestSpin.formationSpinId, spin.formationSpinId);
  assert.equal(
    rooms.spinFormation(created.room.code, created.token).formationSpinId,
    spin.formationSpinId,
  );
  assert.throws(() => rooms.spinFormation(created.room.code, guest.token), { status: 403 });

  const draft = await rooms.setFormation(created.room.code, created.token, spin.formation);
  assert.equal(draft.stage, "draft");
  const firstMember = draft.members.find((member) => member.id === draft.currentTurnMemberId);
  const secondMember = draft.members.find((member) => member.id !== firstMember.id);
  const availableChoice = playerForOpenSlot(draft, firstMember);

  await assert.rejects(
    rooms.pick(
      created.room.code,
      secondMember.id === draft.memberId ? created.token : guest.token,
      availableChoice.player.id,
      availableChoice.slotIndex,
    ),
    { status: 409 },
  );

  const firstToken = firstMember.id === draft.memberId ? created.token : guest.token;
  const secondToken = secondMember.id === draft.memberId ? created.token : guest.token;
  const afterFirstPick = await rooms.pick(
    created.room.code,
    firstToken,
    availableChoice.player.id,
    availableChoice.slotIndex,
  );
  assert.equal(afterFirstPick.currentTurnMemberId, secondMember.id);
  await assert.rejects(
    rooms.pick(
      created.room.code,
      secondToken,
      availableChoice.player.id,
      availableChoice.slotIndex,
    ),
    { status: 409 },
  );

  const afterFirstMember = afterFirstPick.members.find((member) => member.id === secondMember.id);
  const nextChoice = playerForOpenSlot(afterFirstPick, afterFirstMember);
  const afterRound = await rooms.pick(
    created.room.code,
    secondToken,
    nextChoice.player.id,
    nextChoice.slotIndex,
  );
  assert.equal(afterRound.round, 2);
});
