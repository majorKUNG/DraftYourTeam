export const CHAMPIONS_LEAGUE_ID = "champions-league-2026-27";
export const CHAMPIONS_LEAGUE_SEASON = "2026/2027";
export const CHAMPIONS_LEAGUE_DIFFICULTIES = ["all", "after-first", "after-second", "league-phase"];

export function championsLeagueDraftClubs(competition, difficulty = "all") {
  if (!CHAMPIONS_LEAGUE_DIFFICULTIES.includes(difficulty)) throw new Error("Invalid Champions League draft difficulty.");
  if (difficulty === "all") return competition.clubs;
  const entrants = difficulty === "after-first"
    ? [...competition.secondRound, ...competition.playOff, ...competition.leaguePhase]
    : difficulty === "after-second"
      ? [...competition.playOff, ...competition.leaguePhase]
      : competition.leaguePhase;
  const ids = new Set(entrants.map(club => club.id));
  return competition.clubs.filter(club => ids.has(club.id));
}

// Each pair is the approved first-round draw, with the first club at home first.
export const FIRST_ROUND = [
  [["finnliiga", "HJK Helsinki"], ["brack-super-league", "FC Lugano"]],
  [["eliteserien", "FK Bodø/Glimt"], ["metropolitan-division", "FC Nordsjælland"]],
  [["sse-airtricity-men-s-premier-division", "Shamrock Rovers"], ["allsvenskan", "GAIS"]],
  [["sse-airtricity-men-s-premier-division", "Derry City"], ["allsvenskan", "Hammarby IF"]],
  [["sse-airtricity-men-s-premier-division", "Shelbourne"], ["brack-super-league", "FC Sion"]],
  [["sse-airtricity-men-s-premier-division", "Bohemians"], ["liga-hrvatska", "Hajduk Split"]],
  [["sse-airtricity-men-s-premier-division", "St. Pats"], ["brack-super-league", "FC Basel 1893"]],
  [["liga-azerbaijan", "Qarabağ FK"], ["metropolitan-division", "Brøndby IF"]],
  [["liga-bulgaria", "PFC Ludogorets"], ["metropolitan-division", "Viborg FF"]],
  [["superliga", "Univ. Craiova"], ["liga-cyprus", "APOEL FC"]],
  [["superliga", "FC Univ. Cluj"], ["allsvenskan", "IFK Göteborg"]],
  [["superliga", "CFR 1907 Cluj"], ["ukrayina-liha", "Dynamo Kyiv"]],
  [["superliga", "FC Dinamo 1948"], ["allsvenskan", "Djurgårdens IF"]],
  [["superliga", "FC Rapid 1923"], ["magyar-liga", "Ferencvárosi TC"]],
];

export const SECOND_ROUND = [
  ["allsvenskan", "Mjällby AIF"], ["metropolitan-division", "AGF"],
  ["ekstraklasa", "Lech Poznań"], ["brack-super-league", "FC Thun"],
  ["liga-hrvatska", "Dinamo Zagreb"], ["liga-cyprus", "Omonia FC"],
  ["brack-super-league", "FC St. Gallen"], ["metropolitan-division", "FC Midtjylland"],
  ["ekstraklasa", "Jagiellonia"], ["ekstraklasa", "Raków"],
];

export const PLAY_OFF = [
  ["hellas-liga", "AEK Athens"], ["eliteserien", "Viking FK"],
  ["o-bundesliga", "LASK"], ["scottish-premiership", "Celtic"],
];

// The final two entries replace the League Path qualifiers, as agreed.
export const LEAGUE_PHASE = [
  ["premier-league", "Arsenal"], ["premier-league", "Manchester City"],
  ["premier-league", "Man Utd"], ["premier-league", "Aston Villa"],
  ["premier-league", "Liverpool"],
  ["bundesliga", "FC Bayern München"], ["bundesliga", "Borussia Dortmund"],
  ["bundesliga", "RB Leipzig"], ["bundesliga", "VfB Stuttgart"],
  ["laliga-ea-sports", "FC Barcelona"], ["laliga-ea-sports", "Real Madrid"],
  ["laliga-ea-sports", "Atlético de Madrid"], ["laliga-ea-sports", "Villarreal CF"],
  ["laliga-ea-sports", "Real Betis"],
  ["serie-a-enilive", "Lombardia FC"], ["serie-a-enilive", "SSC Napoli"],
  ["serie-a-enilive", "AS Roma"], ["serie-a-enilive", "Como"],
  ["ligue-1-mcdonald-s", "Paris SG"], ["ligue-1-mcdonald-s", "RC Lens"],
  ["ligue-1-mcdonald-s", "LOSC Lille"],
  ["eredivisie", "PSV"], ["eredivisie", "Feyenoord"],
  ["liga-portugal", "FC Porto"], ["liga-portugal", "Sporting CP"],
  ["1a-pro-league", "Club Brugge"], ["ceska-liga", "Slavia Praha"],
  ["trendyol-super-lig", "Galatasaray"], ["ukrayina-liha", "Shakhtar Donetsk"],
  ["trendyol-super-lig", "Fenerbahçe"], ["hellas-liga", "Olympiacos FC"],
];

export async function getChampionsLeague(prisma) {
  const leagues = await prisma.league.findMany({
    where: { season: CHAMPIONS_LEAGUE_SEASON },
    select: {
      code: true,
      clubs: {
        where: { players: { some: { overallRating: { not: null } } } },
        select: { id: true, name: true },
      },
    },
  });
  const byCode = new Map(leagues.map(league => [league.code, league]));
  const find = ([code, name]) => {
    const matches = byCode.get(`fc27-${code}`)?.clubs.filter(club => club.name === name) || [];
    if (matches.length !== 1) throw new Error(`Champions League club unavailable: ${name} (${code}).`);
    return { ...matches[0], association: code };
  };
  const firstRound = FIRST_ROUND.map(pair => pair.map(find));
  const secondRound = SECOND_ROUND.map(find);
  const playOff = PLAY_OFF.map(find);
  const leaguePhase = LEAGUE_PHASE.map(find);
  const clubs = [...firstRound.flat(), ...secondRound, ...playOff, ...leaguePhase];
  if (new Set(clubs.map(club => club.id)).size !== 73) throw new Error("Champions League clubs must be unique.");
  return {
    id: CHAMPIONS_LEAGUE_ID, name: "Champions League", season: CHAMPIONS_LEAGUE_SEASON,
    countryCode: null, clubCount: clubs.length, clubs, firstRound, secondRound, playOff, leaguePhase,
  };
}
