import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { ACHIEVEMENTS, leagueAchievements, leagueIdFromAchievement, recordGuestCompletedDraft, summarizeDraftStats } from "../achievement-rules.js";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const popupCode = section("function showNextAchievement()", "function renderTopBar()");
const activityCode = section("async function recordPlay()", "const flagForPlayer=");

function createHarness({ stats, account = false, apiPost, save = true, reducedMotion = false, league = null }) {
  let saved = { draftDetails: {}, ...structuredClone(stats) };
  const timers = [];
  const classes = new Set();
  const popup = { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } };
  const container = {
    html: "",
    firstElementChild: null,
    set innerHTML(value) { this.html = value; this.firstElementChild = value ? popup : null; },
    get innerHTML() { return this.html; }
  };
  const errors = [];
  const context = vm.createContext({
    ACHIEVEMENTS, leagueAchievements, leagueIdFromAchievement, recordGuestCompletedDraft,
    $: () => container,
    esc: value => String(value),
    requestAnimationFrame: callback => callback(),
    matchMedia: () => ({ matches: reducedMotion }),
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    readGuestProfileStats: () => structuredClone(saved),
    saveGuestProfileStats: value => { if (save) saved = structuredClone(value); return save; },
    renderTopBar: () => {},
    setTopBarStatus: message => errors.push(message),
    console: { error: message => errors.push(message) },
    apiPost,
    DB: { leagues: [] },
    S: { league },
    account: account ? { username: "test" } : null,
    initialStats: stats
  });
  vm.runInContext(`
    let profileStats={streak:initialStats.streak,achievementCount:initialStats.achievements.length,achievements:initialStats.achievements};
    let profileStatsReady=Promise.resolve();
    let profileStatsLoaded=true;
    const knownAchievements=new Set(initialStats.achievements),achievementQueue=[];
    let achievementPopupActive=false;
    ${popupCode}
    ${activityCode}
  `, context);
  return {
    context, container, timers, classes, errors,
    stats: () => saved,
    runTimer(expectedDelay) {
      const timer = timers.shift();
      assert.equal(timer?.delay, expectedDelay);
      timer.callback();
    }
  };
}

test("new achievements are queued once and each remains visible for two seconds", async () => {
  const h = createHarness({ stats: { streak: 0, achievements: ["first_draft"], completedDrafts: { solo: [], party: [] } } });
  await vm.runInContext('unlockAchievement("first_draft")', h.context);
  assert.equal(h.container.innerHTML, "");
  await vm.runInContext('unlockAchievement("hat_trick")', h.context);
  await vm.runInContext('unlockAchievement("five_goals")', h.context);
  await vm.runInContext('unlockAchievement("hat_trick")', h.context);
  assert.match(h.container.innerHTML, /Score a hat-trick/);
  assert.ok(h.classes.has("achievement-popup-visible"));
  h.runTimer(2250);
  assert.equal(h.classes.has("achievement-popup-visible"), false);
  h.runTimer(250);
  assert.match(h.container.innerHTML, /Five goals/);
  h.runTimer(2250);
  h.runTimer(250);
  assert.equal(h.container.innerHTML, "");
  assert.equal(h.timers.length, 0);
});

test("new match achievements are saved and displayed for guests", async () => {
  const h = createHarness({ stats: { streak: 0, achievements: [], completedDrafts: { solo: [], party: [] } } });
  await vm.runInContext('unlockAchievement("comeback_three")', h.context);
  await vm.runInContext('unlockAchievement("lost_lead_two")', h.context);
  assert.deepEqual(h.stats().achievements, ["comeback_three", "lost_lead_two"]);
  assert.match(h.container.innerHTML, /Never back down/);
  h.runTimer(2250);
  h.runTimer(250);
  assert.match(h.container.innerHTML, /Throw the water bottle/);
});

test("guest streak and completed draft achievements produce popups after saving", async () => {
  const yesterday = new Date();
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const ids = [1, 2, 3, 4].map(n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
  const stats = { streak: 6, lastPlayedDate: yesterday.toISOString().slice(0, 10), achievements: [], completedDrafts: { solo: ids, party: [] } };
  const h = createHarness({ stats });
  await vm.runInContext("recordPlay()", h.context);
  await vm.runInContext('recordCompletedDraft("solo","00000000-0000-4000-8000-000000000005")', h.context);
  assert.match(h.container.innerHTML, /Seven-Day Streak/);
  h.runTimer(2250);
  h.runTimer(250);
  assert.match(h.container.innerHTML, /Play 5 drafts/);
  assert.deepEqual(h.stats().achievements, ["streak_7_days", "five_solo_drafts"]);

  const failed = createHarness({ stats, save: false });
  await vm.runInContext("recordPlay()", failed.context);
  assert.equal(failed.container.innerHTML, "");
});

test("guest statistics count drafts beyond five and save party partners and results once", async () => {
  const h = createHarness({ stats: { streak: 0, achievements: [], completedDrafts: { solo: [], party: [] } } });
  const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  for (let i = 1; i <= 6; i++) await vm.runInContext(`recordCompletedDraft("solo","${id(i)}")`, h.context);
  await vm.runInContext(`recordCompletedDraft("party","${id(7)}",["Alex","Sam"])`, h.context);
  await vm.runInContext(`recordCompletedDraft("party","${id(7)}",["Alex","Sam"])`, h.context);
  await vm.runInContext(`recordSeasonResult("party","${id(7)}",7,true,true)`, h.context);
  await vm.runInContext(`recordSeasonResult("party","${id(7)}",7,true,true)`, h.context);
  const stats = h.stats();
  assert.equal(stats.completedDrafts.solo.length, 6);
  assert.equal(stats.completedDrafts.party.length, 1);
  assert.deepEqual(stats.draftDetails[id(7)], { companions: ["Alex", "Sam"], matchWins: 7, leagueWon: true, partyHighest: true });
  await vm.runInContext(`recordSeasonResult("party","${id(7)}",8,true)`, h.context);
  assert.ok(h.errors.some(message => message.includes("different result")));
  assert.equal(h.stats().draftDetails[id(7)].matchWins, 7);
});

test("legacy guest draft counts at the old limit remain marked as minimums", () => {
  const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const saved = { completedDrafts: { solo: [1, 2, 3, 4, 5].map(id), party: [id(6)] }, achievements: [] };
  const context = vm.createContext({
    localStorage: { getItem: () => JSON.stringify(saved) }, PROFILE_STORAGE_KEY: "test",
    isAchievementCode: () => true, summarizeDraftStats, console
  });
  vm.runInContext(section("function readGuestProfileStats()", "function saveGuestProfileStats(") +
    section("function guestStatistics(", "async function showProfile("), context);
  const stats = vm.runInContext("readGuestProfileStats()", context);
  context.stats = stats;
  const summary = vm.runInContext("guestStatistics(stats)", context);
  assert.equal(summary.soloDrafts, 5);
  assert.equal(summary.partyDrafts, 1);
  assert.equal(summary.draftCountIncomplete.solo, true);
  assert.equal(summary.draftCountIncomplete.party, false);
});

test("league-season popups honor reduced motion", async () => {
  const h = createHarness({
    stats: { streak: 0, achievements: [], completedDrafts: { solo: [], party: [] } },
    reducedMotion: true,
    league: { id: "league-1", name: "Premier League", season: "2026/2027" }
  });
  await vm.runInContext('unlockAchievement("league_win:league-1")', h.context);
  assert.match(h.container.innerHTML, /Win Premier League/);
  assert.match(h.container.innerHTML, /Season 2026\/2027/);
  h.runTimer(2000);
  h.runTimer(0);
  assert.equal(h.container.innerHTML, "");
});

test("account activity only notifies newly earned achievements and reports failures", async () => {
  const stats = { streak: 7, achievements: ["streak_7_days"], completedDrafts: { solo: [], party: [] } };
  const h = createHarness({
    stats, account: true,
    apiPost: async path => {
      if (path === "/api/activity/play") return { streak: 7, achievementCount: 1, achievements: ["streak_7_days"] };
      if (path === "/api/activity/drafts") return { streak: 7, achievementCount: 2, achievements: ["streak_7_days", "five_party_drafts"] };
      throw new Error("Save failed");
    }
  });
  await vm.runInContext("recordPlay()", h.context);
  assert.equal(h.container.innerHTML, "");
  await vm.runInContext('recordCompletedDraft("party","00000000-0000-4000-8000-000000000005")', h.context);
  assert.match(h.container.innerHTML, /Play 5 party drafts/);
  await vm.runInContext('unlockAchievement("hat_trick")', h.context);
  assert.ok(h.errors.some(message => message.includes("Save failed")));
  h.runTimer(2250);
  h.runTimer(250);
  assert.equal(h.container.innerHTML, "");
});

test("achievement filters display unlocked cards before locked cards", async () => {
  const buttons = ["all", "account", "player", "team", "league"].map(category => ({
    dataset: { achievementFilter: category },
    setAttribute() {}
  }));
  const grid = { innerHTML: "", scrollTop: 0 };
  const dialog = {
    setAttribute() {},
    querySelectorAll: () => buttons,
    querySelector: selector => selector === ".achievement-grid" ? grid : {},
    addEventListener() {},
    appendChild() {},
    showModal() {}
  };
  const context = vm.createContext({
    ACHIEVEMENTS, leagueAchievements,
    apiGet: async () => [{ id: "league-1", name: "Premier League", season: "2026/2027" }],
    account: null,
    readGuestProfileStats: () => ({ achievements: ["five_party_drafts", "hat_trick", "league_win:league-1"] }),
    document: {
      querySelector: () => null,
      createElement: () => dialog,
      body: { appendChild() {} }
    },
    knownAchievements: new Set(),
    $: () => ({}),
    esc: value => String(value)
  });
  vm.runInContext(section("async function showAchievements()", "function hideTopBar()"), context);
  await vm.runInContext("showAchievements()", context);

  const cards = () => [...grid.innerHTML.matchAll(/achievement-card (achievement-unlocked|achievement-locked)[\s\S]*?<h2>(.*?)<\/h2>/g)]
    .map(([, status, title]) => ({ status, title }));
  const verifyOrder = () => {
    const statuses = cards().map(card => card.status);
    const firstLocked = statuses.indexOf("achievement-locked");
    assert.ok(firstLocked > 0);
    assert.ok(statuses.slice(firstLocked).every(status => status === "achievement-locked"));
  };

  verifyOrder();
  assert.deepEqual(new Set(cards().slice(0, 3).map(card => card.title)), new Set(["Play 5 party drafts", "Score a hat-trick", "Win Premier League"]));
  buttons.find(button => button.dataset.achievementFilter === "account").onclick();
  verifyOrder();
  assert.equal(cards()[0].title, "Play 5 party drafts");
  buttons.find(button => button.dataset.achievementFilter === "league").onclick();
  verifyOrder();
  assert.equal(cards()[0].title, "Win Premier League");
  buttons.find(button => button.dataset.achievementFilter === "team").onclick();
  assert.ok(cards().length > 0);
  assert.ok(cards().every(card => card.status === "achievement-locked"));
});
