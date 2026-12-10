import assert from "node:assert/strict";
import test from "node:test";
import { ACHIEVEMENTS, championsLeagueWinAchievement, highestPartyPlacement, isAchievementCode, leagueAchievements, leagueIdFromAchievement, matchAchievements, recordGuestCompletedDraft, seasonAchievements, summarizeDraftStats } from "../achievement-rules.js";

test("achievements have the appropriate filter categories", () => {
  const categories = Object.fromEntries(ACHIEVEMENTS.map(item => [item.code, item.category]));
  assert.deepEqual(new Set(Object.values(categories)), new Set(["account", "player", "team", "league"]));
  assert.equal(categories.first_party_game, "account");
  assert.equal(categories.hat_trick, "player");
  assert.equal(categories.five_goals, "team");
  assert.equal(categories.first_league_win, "league");
  assert.equal(leagueAchievements([{ id: "league-1", name: "Premier League", season: "2026/2027" }])[0].category, "league");
});

test("league achievements distinguish league seasons by ID", () => {
  const achievements = leagueAchievements([
    { id: "league-2020", name: "Premier League", season: "2020/2021" },
    { id: "league-2026", name: "Premier League", season: "2026/2027" }
  ]);
  assert.notEqual(achievements[0].code, achievements[1].code);
  assert.equal(achievements[0].description, "Season 2020/2021");
  assert.equal(leagueIdFromAchievement(achievements[1].code), "league-2026");
});

test("Champions League win achievements distinguish all four draft pools", () => {
  const difficulties = ["all", "after-first", "after-second", "league-phase"];
  const codes = difficulties.map(championsLeagueWinAchievement);
  assert.equal(new Set(codes).size, 4);
  assert.equal(championsLeagueWinAchievement(), codes[0]);
  for (const code of codes) {
    assert.ok(isAchievementCode(code));
    assert.equal(ACHIEVEMENTS.find(item => item.code === code)?.category, "league");
  }
  assert.throws(() => championsLeagueWinAchievement("invalid"), /difficulty/);
});

test("season achievements distinguish league wins, unbeaten seasons, and completed party games", () => {
  assert.deepEqual(seasonAchievements({ played: 38, losses: 0, isWinner: true, isParty: true, leagueId: "league-1" }),
    ["first_league_win", "league_win:league-1", "unbeaten", "first_party_game"]);
  assert.deepEqual(seasonAchievements({ played: 38, losses: 1, isWinner: false, isParty: false, leagueId: "league-1" }), []);
  assert.deepEqual(seasonAchievements({ played: 0, losses: 0, isWinner: false, isParty: false, leagueId: "league-1" }), []);
});

test("guest draft counts are separate, idempotent and unlock at five", () => {
  const stats = { completedDrafts: { solo: [], party: [] }, achievements: [] };
  for (let i = 0; i < 4; i++) recordGuestCompletedDraft(stats, "solo", `solo-${i}`);
  recordGuestCompletedDraft(stats, "solo", "solo-0");
  assert.deepEqual(stats.achievements, []);
  recordGuestCompletedDraft(stats, "solo", "solo-4");
  for (let i = 0; i < 5; i++) recordGuestCompletedDraft(stats, "party", `party-${i}`);
  assert.deepEqual(stats.achievements, ["five_solo_drafts", "five_party_drafts"]);
});

test("profile wins distinguish solo league, party league and highest human placement", () => {
  const human = { human: true }, other = { human: true }, cpu = { human: false };
  assert.equal(highestPartyPlacement([cpu, human, other], human), true);
  assert.equal(highestPartyPlacement([human, other, cpu], human), true);
  assert.equal(highestPartyPlacement([cpu, other, human], human), false);
  assert.equal(highestPartyPlacement([human, cpu], human), false);
  assert.deepEqual(summarizeDraftStats([
    { mode: "solo", leagueWon: true }, { mode: "solo", matchWins: 20, leagueWon: false },
    { mode: "party", leagueWon: true, partyHighest: true, companions: ["Alex"] },
    { mode: "party", leagueWon: false, partyHighest: true, companions: ["alex", "Pat"] },
    { mode: "party", leagueWon: false, partyHighest: false, companions: ["Pat"] },
  ]), {
    soloDrafts: 2, partyDrafts: 3, soloWins: 1, partyLeagueWins: 1, partyHighestWins: 2,
    mostPlayedWith: [{ name: "Alex", count: 2 }, { name: "Pat", count: 2 }]
  });
});

test("goals and win streak milestones use the requested match thresholds", () => {
  const result = matchAchievements({
    goalsFor: 5, goalsAgainst: 1, scorerIds: ["a", "a", "a", "b", "b"], winStreak: 4
  });
  assert.deepEqual(result, { winStreak: 5, achievements: ["hat_trick", "five_goals", "win_streak_5"] });
  const tenth = matchAchievements({ goalsFor: 1, goalsAgainst: 0, scorerIds: ["a"], winStreak: 9 });
  assert.equal(tenth.achievements.includes("win_streak_10"), true);
  const draw = matchAchievements({ goalsFor: 2, goalsAgainst: 2, scorerIds: ["a", "a"], winStreak: 9 });
  assert.deepEqual(draw, { winStreak: 0, achievements: [] });
  const loss = matchAchievements({ goalsFor: 4, goalsAgainst: 5, scorerIds: ["a", "a", "b", "b"], winStreak: 4 });
  assert.deepEqual(loss, { winStreak: 0, achievements: [] });
});

test("player and team goal milestones are cumulative and require one scorer", () => {
  const evaluate = (goalsFor, scorerIds) => matchAchievements({ goalsFor, goalsAgainst: 0, scorerIds, winStreak: 0 }).achievements;
  assert.deepEqual(evaluate(4, ["a", "a", "a", "a"]), ["hat_trick", "player_four_goals"]);
  assert.deepEqual(evaluate(7, ["a", "a", "a", "a", "a", "b", "b"]),
    ["hat_trick", "player_four_goals", "player_five_goals", "five_goals", "team_six_goals", "team_seven_goals"]);
  assert.deepEqual(evaluate(6, ["a", "a", "a", "b", "b", "b"]), ["hat_trick", "five_goals", "team_six_goals"]);
});

test("comebacks require the specified deficit and final score in chronological order", () => {
  const evaluate = (goalsFor, goalsAgainst, goalSides) =>
    matchAchievements({ goalsFor, goalsAgainst, scorerIds: [], winStreak: 0, goalSides }).achievements;
  assert.deepEqual(evaluate(3, 2, ["against", "against", "for", "for", "for"]), ["comeback_two"]);
  assert.deepEqual(evaluate(4, 3, ["against", "against", "against", "for", "for", "for", "for"]), ["comeback_three"]);
  assert.deepEqual(evaluate(3, 2, ["for", "against", "against", "for", "for"]), []);
  assert.deepEqual(evaluate(2, 2, ["against", "against", "for", "for"]), []);
  assert.deepEqual(evaluate(4, 2, ["against", "against", "for", "for", "for", "for"]), []);
  assert.deepEqual(evaluate(4, 3, ["against", "against", "for", "against", "for", "for", "for"]), []);
});

test("lost-lead achievements require the specified lead and final loss", () => {
  const evaluate = (goalsFor, goalsAgainst, goalSides) =>
    matchAchievements({ goalsFor, goalsAgainst, scorerIds: [], winStreak: 1, goalSides }).achievements;
  assert.deepEqual(evaluate(2, 3, ["for", "for", "against", "against", "against"]), ["lost_lead_two"]);
  assert.deepEqual(evaluate(3, 4, ["for", "for", "for", "against", "against", "against", "against"]), ["lost_lead_three"]);
  assert.deepEqual(evaluate(2, 3, ["against", "for", "for", "against", "against"]), []);
  assert.deepEqual(evaluate(3, 4, ["for", "for", "against", "for", "against", "against", "against"]), []);
  assert.deepEqual(evaluate(2, 2, ["for", "for", "against", "against"]), []);
  assert.deepEqual(evaluate(2, 4, ["for", "for", "against", "against", "against", "against"]), []);
});
