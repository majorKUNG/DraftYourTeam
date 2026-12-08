// Four groups of nine vertices. Every vertex plays twice against every group.
const FIXTURES = [
  [[0,10],[1,2],[11,21],[20,30],[19,29],[27,28],[8,9],[26,18],[16,17],[7,35],[12,31],[3,22],[13,32],[4,23],[14,33],[5,24],[6,25],[15,34]],
  [[0,27],[8,26],[17,9],[18,19],[1,28],[10,11],[2,20],[29,30],[25,35],[6,7],[16,34],[12,21],[3,4],[22,31],[13,14],[5,15],[23,24],[32,33]],
  [[0,1],[10,19],[9,18],[28,29],[20,21],[11,12],[2,30],[3,13],[4,31],[22,32],[5,23],[14,24],[33,34],[6,15],[16,25],[7,8],[17,26],[35,27]],
  [[8,0],[18,27],[17,35],[9,28],[19,20],[10,29],[1,11],[2,3],[12,30],[21,22],[31,32],[13,23],[4,5],[14,15],[24,33],[6,34],[7,16],[25,26]],
  [[0,28],[8,18],[7,17],[1,19],[9,10],[26,27],[11,20],[2,29],[16,35],[24,34],[15,25],[5,6],[23,33],[14,32],[4,22],[3,12],[13,31],[21,30]],
  [[0,9],[19,28],[17,18],[8,27],[10,20],[1,29],[2,11],[12,13],[22,23],[4,32],[5,14],[3,21],[30,31],[6,33],[15,24],[16,26],[34,35],[7,25]],
  [[0,18],[9,19],[17,27],[8,35],[7,26],[10,28],[1,20],[11,29],[3,30],[21,31],[2,12],[13,22],[4,14],[23,32],[5,33],[15,16],[6,24],[25,34]],
  [[0,19],[1,10],[2,21],[3,31],[4,13],[5,32],[6,16],[7,34],[8,17],[9,27],[11,30],[12,22],[14,23],[15,33],[18,28],[20,29],[24,25],[26,35]],
];

function shuffle(items, random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function orientFixtures() {
  const edges = FIXTURES.flat().map(([a, b]) => ({ a, b }));
  const oriented = [];
  for (let first = 0; first < 4; first++) for (let second = first; second < 4; second++) {
    const adjacent = Array.from({ length: 36 }, () => []);
    edges.forEach((edge, index) => {
      const pots = [Math.floor(edge.a / 9), Math.floor(edge.b / 9)].sort();
      if (pots[0] !== first || pots[1] !== second) return;
      adjacent[edge.a].push(index);
      adjacent[edge.b].push(index);
    });
    const used = new Set();
    function visit(vertex) {
      while (adjacent[vertex].length) {
        const index = adjacent[vertex].pop();
        if (used.has(index)) continue;
        used.add(index);
        const edge = edges[index], next = edge.a === vertex ? edge.b : edge.a;
        oriented[index] = [vertex, next];
        visit(next);
      }
    }
    for (let vertex = 0; vertex < 36; vertex++) visit(vertex);
  }
  return FIXTURES.map((day, index) => oriented.slice(index * 18, index * 18 + day.length));
}

const ORIENTED_FIXTURES = orientFixtures();

function associationConflicts(teams) {
  const opponents = Array.from({ length: 36 }, () => new Map());
  let same = 0, excess = 0;
  for (const [a, b] of FIXTURES.flat()) {
    if (teams[a].association === teams[b].association) same++;
    for (const [team, opponent] of [[a, b], [b, a]]) {
      const country = teams[opponent].association;
      opponents[team].set(country, (opponents[team].get(country) || 0) + 1);
    }
  }
  for (const countries of opponents) for (const count of countries.values()) excess += Math.max(0, count - 2);
  return same * 10 + excess;
}

export function drawLeaguePhase(teams, random = Math.random) {
  if (teams.length !== 36 || new Set(teams.map(team => team.id)).size !== 36) {
    throw new Error("The league phase requires 36 different clubs.");
  }
  const ranked = [...teams].sort((a, b) => b.str - a.str || a.id.localeCompare(b.id));
  let order = Array.from({ length: 4 }, (_, pot) => shuffle(ranked.slice(pot * 9, pot * 9 + 9), random)).flat();
  let score = associationConflicts(order), best = [...order], bestScore = score;
  for (let i = 0; i < 30000 && bestScore; i++) {
    const pot = Math.floor(random() * 4) * 9;
    const a = pot + Math.floor(random() * 9), b = pot + Math.floor(random() * 9);
    if (a === b) continue;
    [order[a], order[b]] = [order[b], order[a]];
    const next = associationConflicts(order);
    const temperature = 0.1 + 2 * (1 - (i % 3000) / 3000);
    if (next <= score || random() < Math.exp((score - next) / temperature)) {
      score = next;
      if (score < bestScore) { best = [...order]; bestScore = score; }
    } else {
      [order[a], order[b]] = [order[b], order[a]];
    }
    if (i % 3000 === 2999) { order = [...best]; score = bestScore; }
  }
  return {
    pots: Array.from({ length: 4 }, (_, pot) => best.slice(pot * 9, pot * 9 + 9)),
    days: ORIENTED_FIXTURES.map(day => day.map(([home, away]) => [best[home], best[away]])),
    associationRestrictionsRelaxed: bestScore > 0,
  };
}

function goals(mean, random) {
  const limit = Math.exp(-mean);
  let count = 0, value = 1;
  do { count++; value *= random(); } while (value > limit);
  return count - 1;
}

function match(home, away, random) {
  return {
    home, away,
    homeGoals: goals(1.3 * Math.exp((home.str - away.str) / 18) + 0.1, random),
    awayGoals: goals(1.1 * Math.exp((away.str - home.str) / 18) + 0.1, random),
  };
}

function pairsFor(teams, random) {
  const remaining = shuffle(teams, random);
  function pair(items) {
    if (!items.length) return [];
    const first = items[0];
    for (let i = 1; i < items.length; i++) {
      if (first.association === items[i].association) continue;
      const next = pair(items.slice(1, i).concat(items.slice(i + 1)));
      if (next) return [[first, items[i]], ...next];
    }
    return null;
  }
  return pair(remaining) || Array.from({ length: remaining.length / 2 }, (_, i) => remaining.slice(i * 2, i * 2 + 2));
}

function sortTable(table) {
  const rows = [...table], byId = new Map(rows.map(row => [row.team.id, row]));
  const opponentTotal = (row, value) => row.opponents.reduce((sum, id) => sum + value(byId.get(id)), 0);
  return rows.sort((a, b) => b.points - a.points || (b.gf - b.ga) - (a.gf - a.ga) ||
    b.gf - a.gf || b.awayGoals - a.awayGoals || b.wins - a.wins || b.awayWins - a.awayWins ||
    opponentTotal(b, row => row.points) - opponentTotal(a, row => row.points) ||
    opponentTotal(b, row => row.gf - row.ga) - opponentTotal(a, row => row.gf - row.ga) ||
    opponentTotal(b, row => row.gf) - opponentTotal(a, row => row.gf) ||
    b.team.str - a.team.str || a.team.id.localeCompare(b.team.id));
}

function updateTable(table, game) {
  const home = table.get(game.home.id), away = table.get(game.away.id);
  home.opponents.push(game.away.id); away.opponents.push(game.home.id);
  away.awayGoals += game.awayGoals;
  if (game.awayGoals > game.homeGoals) away.awayWins++;
  for (const [row, scored, conceded] of [[home, game.homeGoals, game.awayGoals], [away, game.awayGoals, game.homeGoals]]) {
    row.played++; row.gf += scored; row.ga += conceded;
    if (scored > conceded) { row.wins++; row.points += 3; }
    else if (scored === conceded) { row.draws++; row.points++; }
    else row.losses++;
  }
}

export function simulateChampionsLeague(competition, managers, random = Math.random) {
  if (!managers.length || managers.length > 8) throw new Error("The competition needs one to eight managers.");
  const byId = new Map(competition.clubs.map(team => [team.id, { ...team }]));
  if (byId.size !== 73 || [...byId.values()].some(team => !Number.isFinite(team.str))) {
    throw new Error("Champions League clubs or ratings are unavailable.");
  }
  const resolve = clubs => clubs.map(club => {
    const team = byId.get(club.id);
    if (!team) throw new Error("A competition club is unavailable.");
    return team;
  });
  const first = competition.firstRound.map(pair => resolve(pair));
  const assignments = shuffle(first.flat(), random);
  managers.forEach((manager, index) => Object.assign(assignments[index], {
    managerName: manager.name, managerId: manager.managerId, country: manager.country, human: true,
    slots: manager.slots, str: manager.str,
  }));
  const screens = [], allMatches = [], eliminated = [];
  function ties(title, pairs, final = false) {
    const firstLeg = pairs.map(([home, away]) => match(home, away, random));
    const secondLeg = final ? [] : pairs.map(([home, away]) => match(away, home, random));
    allMatches.push(...firstLeg, ...secondLeg);
    screens.push({ title: `${title}${final ? "" : " · first leg"}`, matches: firstLeg });
    const winners = pairs.map(([home, away], i) => {
      const a = firstLeg[i].homeGoals + (final ? 0 : secondLeg[i].awayGoals);
      const b = firstLeg[i].awayGoals + (final ? 0 : secondLeg[i].homeGoals);
      const winner = a === b ? (random() < 0.5 ? home : away) : a > b ? home : away;
      eliminated.push(winner.id === home.id ? away : home);
      const last = final ? firstLeg[i] : secondLeg[i];
      last.winner = winner;
      if (!final) last.aggregate = { home: b, away: a };
      if (a === b) last.penalties = true;
      return winner;
    });
    if (!final) screens.push({ title: `${title} · second leg`, matches: secondLeg });
    screens.at(-1).eliminated = eliminated.slice(-pairs.length);
    return winners;
  }
  let winners = ties("First qualifying round", first);
  winners = ties("Second qualifying round", pairsFor([...winners, ...resolve(competition.secondRound)], random));
  winners = ties("Third qualifying round", pairsFor(winners, random));
  winners = ties("Qualifying play-offs", pairsFor([...winners, ...resolve(competition.playOff)], random));
  const leagueTeams = [...resolve(competition.leaguePhase), ...winners];
  const draw = drawLeaguePhase(leagueTeams, random);
  const table = new Map(leagueTeams.map(team => [team.id, { team, played: 0, wins: 0, draws: 0, losses: 0, gf: 0, ga: 0, points: 0, awayGoals: 0, awayWins: 0, opponents: [] }]));
  for (const [index, day] of draw.days.entries()) {
    const matches = day.map(([home, away]) => match(home, away, random));
    allMatches.push(...matches);
    matches.forEach(game => updateTable(table, game));
    screens.push({ title: `League phase · matchday ${index + 1} of 8`, matches,
      table: sortTable(table.values()).map(row => ({ ...row, opponents: [...row.opponents] })), associationRestrictionsRelaxed: draw.associationRestrictionsRelaxed });
  }
  const ranked = sortTable(table.values()).map(row => row.team);
  const leagueEliminated = ranked.slice(24);
  eliminated.push(...leagueEliminated);
  screens.at(-1).eliminated = leagueEliminated;
  const playoffPairs = Array.from({ length: 8 }, (_, i) => [ranked[23 - i], ranked[8 + i]]);
  const playoffWinners = ties("Knockout play-offs", playoffPairs);
  const roundOf16Order = [6, 7, 4, 5, 2, 3, 0, 1];
  winners = ties("Round of 16", roundOf16Order.map((index, i) => [playoffWinners[index], ranked[i]]));
  winners = ties("Quarter-finals", pairsFor(winners, random));
  winners = ties("Semi-finals", pairsFor(winners, random));
  const champion = ties("Final", [winners], true)[0];
  return { screens, champion, assignments: assignments.slice(0, managers.length), allMatches, leagueTable: sortTable(table.values()), eliminated };
}
