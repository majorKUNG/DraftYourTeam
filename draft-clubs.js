export function eligibleDraftClubs(clubs, offeredClubIds) {
  const counts = new Map();
  for (const id of offeredClubIds) counts.set(id, (counts.get(id) || 0) + 1);
  return clubs.filter(club => (counts.get(club.id) || 0) < 2);
}
