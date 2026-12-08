export const FORMATION_POSITIONS = {
  "4-3-3": [["LW", "ST", "RW"], ["CM", "CDM", "CM"], ["LB", "CB", "CB", "RB"], ["GK"]],
  "4-4-2": [["ST", "ST"], ["LM", "CM", "CM", "RM"], ["LB", "CB", "CB", "RB"], ["GK"]],
  "4-5-1": [["ST"], ["LM", "CM", "CM", "CM", "RM"], ["LB", "CB", "CB", "RB"], ["GK"]],
  "3-5-2": [["ST", "ST"], ["LWB", "CM", "CM", "CM", "RWB"], ["CB", "CB", "CB"], ["GK"]],
  "5-2-3": [["LW", "ST", "RW"], ["LWB", "CM", "CM", "RWB"], ["CB", "CB", "CB"], ["GK"]],
  "4-3-1-2": [["ST", "ST"], ["CAM"], ["CM", "CDM", "CM"], ["LB", "CB", "CB", "RB"], ["GK"]],
  "5-3-2": [["ST", "ST"], ["CM", "CM", "CM"], ["LB", "CB", "CB", "CB", "RB"], ["GK"]],
  "4-2-4": [["LW", "ST", "ST", "RW"], ["CDM", "CDM"], ["LB", "CB", "CB", "RB"], ["GK"]],
  "5-4-1": [["ST"], ["LM", "CM", "CM", "RM"], ["LB", "CB", "CB", "CB", "RB"], ["GK"]],
};

export const FORMATION_NAMES = Object.keys(FORMATION_POSITIONS);

export const POSITION_COORDINATES = {
  ST: { x: 50, y: 10 },
  LF: { x: 25, y: 19 },
  CF: { x: 50, y: 19 },
  RF: { x: 75, y: 19 },
  LW: { x: 10, y: 23 },
  RW: { x: 90, y: 23 },
  CAM: { x: 50, y: 31 },
  LM: { x: 10, y: 44 },
  CM: { x: 50, y: 44 },
  RM: { x: 90, y: 44 },
  CDM: { x: 50, y: 61 },
  LWB: { x: 10, y: 66 },
  RWB: { x: 90, y: 66 },
  LB: { x: 10, y: 75 },
  CB: { x: 50, y: 75 },
  RB: { x: 90, y: 75 },
  GK: { x: 50, y: 93 },
};

export const POSITION_GROUPS = {
  DEF: ["LWB", "LB", "CB", "RB", "RWB"],
  MID: ["LM", "CM", "CDM", "CAM", "RM"],
  ATT: ["LW", "LF", "CF", "RF", "RW", "ST"],
};

const POSITION_GROUP_BY_CODE = Object.fromEntries(
  Object.entries(POSITION_GROUPS).flatMap(([group, positions]) =>
    positions.map((position) => [position, group]),
  ),
);

export function positionCodes(position) {
  return String(position || "")
    .toUpperCase()
    .split(/[,\s/]+/)
    .filter(Boolean);
}

export function fallbackSlotIndexes(slots, position, occupied = new Set()) {
  const positions = new Set(positionCodes(position));
  const groups = new Set(
    [...positions].map((code) => POSITION_GROUP_BY_CODE[code]).filter(Boolean),
  );
  return slots.flatMap((slot, index) => {
    if (slot.p || occupied.has(index) || positions.has(slot.pos)) return [];
    if (slot.pos === "GK") return [index];
    return groups.has(POSITION_GROUP_BY_CODE[slot.pos]) ? [index] : [];
  });
}

export function compatibleSlotIndexes(slots, position, occupied = new Set()) {
  const positions = new Set(positionCodes(position));
  return slots.flatMap((slot, index) =>
    !slot.p && !occupied.has(index) && positions.has(slot.pos) ? [index] : [],
  );
}

export function slotsFor(formation) {
  const rows = FORMATION_POSITIONS[formation];
  if (!rows) throw new Error(`Unknown formation: ${formation}`);

  const rowY = [18, 44, 68, 89];
  const allPositions = rows.flat();
  const counts = new Map();
  for (const position of allPositions) {
    counts.set(position, (counts.get(position) || 0) + 1);
  }
  const occurrences = new Map();
  return rows.flatMap((positions, rowIndex) =>
    positions.map((position, index) => {
      const occurrence = occurrences.get(position) || 0;
      occurrences.set(position, occurrence + 1);
      const coordinates = POSITION_COORDINATES[position];
      return {
        pos: position,
        x: coordinates
          ? coordinates.x + (occurrence - (counts.get(position) - 1) / 2) * 20
          : ((index + 1) * 100) / (positions.length + 1),
        y: coordinates?.y ?? rowY[rowIndex],
        p: null,
      };
    }),
  );
}
