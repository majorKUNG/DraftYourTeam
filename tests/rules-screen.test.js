import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const rulesCode = source.slice(source.indexOf("function rules(solo)"), source.indexOf("/* ---- Formation carousel ---- */"));

function createScreen(party, champions = false) {
  const S = party
    ? { mode: "party", partyCode: "TEST" }
    : { mode: "solo", ...(champions ? { league: { id: "cl" } } : {}) };
  let choices = [], formationCalls = 0, selectedRule = null, appliedRoom = null, leagueCalls = 0;
  const backButton = { disabled: false };
  const startSessionButton = {};
  const championsDifficulty = { value: "league-phase" };
  const status = { textContent: "" };
  const app = {
    html: "",
    set innerHTML(value) {
      this.html = value;
      choices = [...value.matchAll(/class="card pick" data-r="(\d+)"/g)]
        .map(match => ({ dataset: { r: match[1] }, style: {} }));
    }
  };
  const context = vm.createContext({
    S, app, user: { name: "Manager" },
    topBarVisible: true, hideTopBar: () => { context.topBarVisible = false; },
    CHAMPIONS_LEAGUE_ID: "cl",
    document: { querySelectorAll: () => choices },
    $: selector => ({
      "#rules-back": backButton,
      "#start-session": startSessionButton,
      "#champions-difficulty": championsDifficulty,
    }[selector] || status),
    leagues: () => { leagueCalls++; },
    formation: () => { formationCalls++; },
    championsDifficultyHTML: () => '<option value="league-phase">League phase</option>',
    partyRoomAction: async (action, body) => {
      if (action === "return-to-lobby") return { stage: "lobby" };
      selectedRule = { action, rule: body.rule };
      return { stage: "formation" };
    },
    applyPartyRoom: async room => { appliedRoom = room; }
  });
  vm.runInContext(rulesCode, context);
  vm.runInContext(`rules(${party ? 0 : 1})`, context);
  return {
    S, app,
    choices: () => choices,
    backButton: () => backButton,
    startSessionButton: () => startSessionButton,
    formationCalls: () => formationCalls,
    selectedRule: () => selectedRule,
    appliedRoom: () => appliedRoom,
    leagueCalls: () => leagueCalls,
    topBarVisible: () => context.topBarVisible
  };
}

test("solo offers only random clubs and starts formation selection", async () => {
  const screen = createScreen(false);
  assert.equal(screen.topBarVisible(), false);
  assert.match(screen.app.html, /class="ghost page-back" id="rules-back"[^>]*aria-label="Back to league selection">&lt;<\/button><h2>Draft rules<\/h2>/);
  assert.deepEqual(screen.choices().map(choice => choice.dataset.r), ["1"]);
  assert.doesNotMatch(screen.app.html, /Shared club, random order/);
  await screen.choices()[0].onclick();
  assert.equal(screen.S.rule, 1);
  assert.equal(screen.formationCalls(), 1);
});

test("solo back returns to league selection", async () => {
  const screen = createScreen(false);
  assert.match(screen.app.html, /aria-label="Back to league selection">&lt;<\/button>/);
  await screen.backButton().onclick();
  assert.equal(screen.leagueCalls(), 1);
});

test("solo Champions League starts with a clear Start session button", async () => {
  const screen = createScreen(false, true);
  assert.match(screen.app.html, /<button id="start-session" type="button">Start session<\/button>/);
  assert.doesNotMatch(screen.app.html, /class="card pick" data-r="1"/);
  await screen.startSessionButton().onclick();
  assert.equal(screen.S.rule, 1);
  assert.equal(screen.S.championsDifficulty, "league-phase");
  assert.equal(screen.formationCalls(), 1);
});

test("party retains the shared-club rule", async () => {
  const screen = createScreen(true);
  assert.deepEqual(screen.choices().map(choice => choice.dataset.r), ["1", "2"]);
  assert.match(screen.app.html, /Shared club, random order/);
  await screen.choices()[1].onclick();
  assert.equal(screen.S.rule, 2);
  assert.deepEqual(screen.selectedRule(), { action: "rule", rule: 2 });
  assert.deepEqual(screen.appliedRoom(), { stage: "formation" });
});

test("party back returns the host to the lobby", async () => {
  const screen = createScreen(true);
  assert.equal(screen.topBarVisible(), false);
  assert.match(screen.app.html, /aria-label="Back to party lobby">&lt;<\/button>/);
  await screen.backButton().onclick();
  assert.deepEqual(screen.appliedRoom(), { stage: "lobby" });
});
