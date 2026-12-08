export function createPartySimulationRandom(room) {
  let seed = room.simulationSeed;
  if (typeof seed !== "string" || !seed) {
    if (
      typeof room.code !== "string" ||
      typeof room.formation !== "string" ||
      typeof room.selectedLeague?.id !== "string" ||
      !Array.isArray(room.members)
    ) {
      throw new Error("The shared simulation data is unavailable.");
    }

    seed = JSON.stringify([
      room.code,
      room.selectedLeague.id,
      room.formation,
      room.draftRule,
      room.members.map((member) => {
        if (!Array.isArray(member.picks)) {
          throw new Error("The shared draft picks are unavailable.");
        }
        return [
          member.id,
          member.name,
          member.picks.map((pick) => [
            pick.playerId,
            pick.slotIndex,
            pick.slotPosition,
            pick.position,
            pick.overallRating,
            pick.clubId,
          ]),
        ];
      }),
    ]);
  }

  let state = 2166136261;
  for (let index = 0; index < seed.length; index++) {
    state = Math.imul(state ^ seed.charCodeAt(index), 16777619) >>> 0;
  }

  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
