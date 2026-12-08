import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const rulesCode = source.slice(source.indexOf("function rules(solo)"), source.indexOf("/* ---- Formation carousel ---- */"));

function createScreen(party) {
  const S = party ? { mode: "party", partyCode: "TEST" } : { mode: "solo" };
  let choices = [], formationCalls = 0, selectedRule = null, appliedRoom = null;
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
    document: { querySelectorAll: () => choices },
    formation: () => { formationCalls++; },
    partyRoomAction: async (action, body) => { selectedRule = { action, rule: body.rule }; return { stage: "formation" }; },
    applyPartyRoom: async room => { appliedRoom = room; }
  });
  vm.runInContext(rulesCode, context);
  vm.runInContext(`rules(${party ? 0 : 1})`, context);
  return {
    S, app,
    choices: () => choices,
    formationCalls: () => formationCalls,
    selectedRule: () => selectedRule,
    appliedRoom: () => appliedRoom
  };
}

test("solo offers only random clubs and starts formation selection", async () => {
  const screen = createScreen(false);
  assert.deepEqual(screen.choices().map(choice => choice.dataset.r), ["1"]);
  assert.doesNotMatch(screen.app.html, /Shared club, random order/);
  await screen.choices()[0].onclick();
  assert.equal(screen.S.rule, 1);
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
