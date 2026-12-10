export const ACHIEVEMENTS = [
  { code: "first_draft", category: "account", icon: "⚽", title: "First Draft", description: "Complete your first draft." },
  { code: "first_league_win", category: "league", icon: "🏆", title: "League Champion", description: "Finish first in a league." },
  { code: "champions_win_all", category: "league", icon: "🏆", title: "Champions League: All Clubs", description: "Win the Champions League drafting from all participating clubs." },
  { code: "champions_win_after_first", category: "league", icon: "🏆", title: "Champions League: After First Qualifying Round", description: "Win the Champions League without first qualifying round entrants in the draft pool." },
  { code: "champions_win_after_second", category: "league", icon: "🏆", title: "Champions League: After Second Qualifying Round", description: "Win the Champions League without first or second qualifying round entrants in the draft pool." },
  { code: "champions_win_league_phase", category: "league", icon: "🏆", title: "Champions League: League Phase", description: "Win the Champions League drafting only from direct league-phase entrants." },
  { code: "streak_7_days", category: "account", icon: "🔥", title: "Seven-Day Streak", description: "Play on seven consecutive days." },
  { code: "hat_trick", category: "player", icon: "⚽", title: "Score a hat-trick", description: "One of your players scores at least three goals in a match." },
  { code: "player_four_goals", category: "player", icon: "⚽", title: "Is that Haalands debut?", description: "One of your players scores at least four goals in a match." },
  { code: "player_five_goals", category: "player", icon: "⚽", title: "give that man a contract", description: "One of your players scores at least five goals in a match." },
  { code: "five_goals", category: "team", icon: "🥅", title: "Five goals", description: "Your team scores at least five goals in a match." },
  { code: "team_six_goals", category: "team", icon: "🥅", title: "Is this tennis?", description: "Your team scores at least six goals in a match." },
  { code: "team_seven_goals", category: "team", icon: "🥅", title: "first six and then seven... six.. se...", description: "Your team scores at least seven goals in a match." },
  { code: "comeback_two", category: "team", icon: "🔥", title: "Comeback king", description: "Win 3–2 after trailing 0–2 in the same match." },
  { code: "comeback_three", category: "team", icon: "🔥", title: "Never back down", description: "Win 4–3 after trailing 0–3 in the same match." },
  { code: "lost_lead_two", category: "team", icon: "💧", title: "Throw the water bottle", description: "Lose 2–3 after leading 2–0 in the same match." },
  { code: "lost_lead_three", category: "team", icon: "🤐", title: "Silent treatment", description: "Lose 3–4 after leading 3–0 in the same match." },
  { code: "win_streak_5", category: "team", icon: "🔥", title: "5 win streak", description: "Win five consecutive matches in one season." },
  { code: "win_streak_10", category: "team", icon: "🔥", title: "10 win streak", description: "Win ten consecutive matches in one season." },
  { code: "unbeaten", category: "team", icon: "🛡️", title: "Unbeaten", description: "Finish a league season without a loss." },
  { code: "first_party_game", category: "account", icon: "🎉", title: "Finish first Party Draft", description: "Finish your first party game." },
  { code: "five_solo_drafts", category: "account", icon: "📋", title: "Play 5 drafts", description: "Complete five solo drafts." },
  { code: "five_party_drafts", category: "account", icon: "👥", title: "Play 5 party drafts", description: "Complete five party drafts." }
];

const codes = new Set(ACHIEVEMENTS.map(item => item.code));
const leagueCodePattern = /^league_win:([A-Za-z0-9_-]{1,128})$/;

export function championsLeagueWinAchievement(difficulty = "all") {
  const codesByDifficulty = {
    all: "champions_win_all",
    "after-first": "champions_win_after_first",
    "after-second": "champions_win_after_second",
    "league-phase": "champions_win_league_phase",
  };
  if (!Object.hasOwn(codesByDifficulty, difficulty)) throw new Error("Invalid Champions League draft difficulty.");
  return codesByDifficulty[difficulty];
}

export function leagueAchievementCode(leagueId) {
  const code = `league_win:${leagueId}`;
  if (!leagueCodePattern.test(code)) throw new Error("Invalid league achievement ID.");
  return code;
}

export function leagueIdFromAchievement(code) {
  return typeof code === "string" ? leagueCodePattern.exec(code)?.[1] || null : null;
}

export function isAchievementCode(code) {
  return codes.has(code) || leagueIdFromAchievement(code) !== null;
}

export function leagueAchievements(leagues) {
  return leagues.map(league => ({
    code: leagueAchievementCode(league.id),
    category: "league",
    icon: "🏆",
    title: `Win ${league.name}`,
    description: `Season ${league.season || "unavailable"}`
  }));
}

export function matchAchievements({ goalsFor, goalsAgainst, scorerIds, winStreak, goalSides = [] }) {
  const nextWinStreak = goalsFor > goalsAgainst ? winStreak + 1 : 0;
  const achievements = [];
  const counts = new Map();
  for (const id of scorerIds) {
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const mostGoals = Math.max(0, ...counts.values());
  if (mostGoals >= 3) achievements.push("hat_trick");
  if (mostGoals >= 4) achievements.push("player_four_goals");
  if (mostGoals >= 5) achievements.push("player_five_goals");
  if (goalsFor >= 5) achievements.push("five_goals");
  if (goalsFor >= 6) achievements.push("team_six_goals");
  if (goalsFor >= 7) achievements.push("team_seven_goals");
  let scored = 0, conceded = 0, downTwo = false, downThree = false, upTwo = false, upThree = false;
  for (const side of goalSides) {
    if (side === "for") scored++;
    else if (side === "against") conceded++;
    if (scored === 0 && conceded === 2) downTwo = true;
    if (scored === 0 && conceded === 3) downThree = true;
    if (scored === 2 && conceded === 0) upTwo = true;
    if (scored === 3 && conceded === 0) upThree = true;
  }
  if (goalsFor === 3 && goalsAgainst === 2 && downTwo) achievements.push("comeback_two");
  if (goalsFor === 4 && goalsAgainst === 3 && downThree) achievements.push("comeback_three");
  if (goalsFor === 2 && goalsAgainst === 3 && upTwo) achievements.push("lost_lead_two");
  if (goalsFor === 3 && goalsAgainst === 4 && upThree) achievements.push("lost_lead_three");
  if (nextWinStreak >= 5) achievements.push("win_streak_5");
  if (nextWinStreak >= 10) achievements.push("win_streak_10");
  return { winStreak: nextWinStreak, achievements };
}

export function seasonAchievements({ played, losses, isWinner, isParty, leagueId }) {
  const achievements = [];
  if (isWinner) achievements.push("first_league_win", leagueAchievementCode(leagueId));
  if (played > 0 && losses === 0) achievements.push("unbeaten");
  if (isParty) achievements.push("first_party_game");
  return achievements;
}

export function recordGuestCompletedDraft(stats, mode, draftId) {
  const ids = stats.completedDrafts[mode];
  if (!ids) throw new Error("Invalid completed draft mode.");
  if (!ids.includes(draftId)) ids.push(draftId);
  const code = mode === "solo" ? "five_solo_drafts" : "five_party_drafts";
  if (ids.length >= 5 && !stats.achievements.includes(code)) stats.achievements.push(code);
}

export function highestPartyPlacement(sorted, manager) {
  return sorted.filter(team => team.human).length >= 2 &&
    sorted.find(team => team.human) === manager;
}

export function summarizeDraftStats(drafts, historicalGames = []) {
  const counts = { solo: 0, party: 0 };
  let soloWins = 0, partyLeagueWins = 0, partyHighestWins = 0;
  const companions = new Map();
  for (const draft of [...drafts, ...historicalGames]) {
    if (!draft.historical) counts[draft.mode]++;
    if (draft.mode === "party" && draft.legacyPartyStats) continue;
    if (draft.leagueWon === true) {
      if (draft.mode === "solo") soloWins++;
      else partyLeagueWins++;
    }
    if (draft.mode === "party" && draft.partyHighest === true) partyHighestWins++;
    const seen = new Set();
    for (const name of draft.companions || []) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = companions.get(key) || { name, count: 0 };
      entry.count++;
      companions.set(key, entry);
    }
  }
  let mostPlayed = 0;
  for (const item of companions.values()) mostPlayed = Math.max(mostPlayed, item.count);
  return {
    soloDrafts: counts.solo,
    partyDrafts: counts.party,
    soloWins,
    partyLeagueWins,
    partyHighestWins,
    mostPlayedWith: [...companions.values()].filter(item => item.count === mostPlayed)
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
