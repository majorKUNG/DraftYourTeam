import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const pageCode = source.slice(source.indexOf("async function renderLeagueTeams()"), source.indexOf("function renderFormationGallery()"));

function createPage() {
  const calls = [];
  let html = "";
  let status = { textContent: "" };
  let list = { innerHTML: "" };
  let stepButtons = [];
  let options = [];
  let currentButton;
  let menu;
  let picker;
  const app = {
    set innerHTML(value) {
      html = value;
      status = { textContent: "" };
      list = { innerHTML: "" };
      stepButtons = [...value.matchAll(/data-league-step="(-?\d+)"/g)].map((match) => ({
        dataset: { leagueStep: match[1] },
        onclick: null,
      }));
      options = [...value.matchAll(/data-league-option="(\d+)" aria-selected="(true|false)"/g)].map((match) => ({
        dataset: { leagueOption: match[1] },
        attributes: { "aria-selected": match[2] },
        focused: false,
        onclick: null,
        getAttribute(name) { return this.attributes[name] ?? null; },
        setAttribute(name, content) { this.attributes[name] = content; },
        focus() { this.focused = true; },
        closest(selector) { return selector === "[data-league-option]" ? this : null; },
        insidePicker: true,
      }));
      const currentMatch = /id="league-teams-current"[^>]*aria-expanded="(true|false)"/.exec(value);
      currentButton = {
        attributes: { "aria-expanded": currentMatch?.[1] ?? "false" },
        onclick: null,
        onkeydown: null,
        getAttribute(name) { return this.attributes[name] ?? null; },
        setAttribute(name, content) { this.attributes[name] = content; },
        focus() { this.focused = true; },
        insidePicker: true,
      };
      const menuTag = /<div class="league-teams-menu"[^>]*>/.exec(value)?.[0] ?? "";
      menu = { hidden: /\shidden(?:\s|>)/.test(menuTag), onkeydown: null };
      picker = { contains(target) { return target?.insidePicker === true; } };
    },
    get innerHTML() { return html; },
    querySelector(selector) {
      if (selector === '[role="status"]' || selector === "#league-teams-status") return status;
      if (selector === "#league-teams-list") return list;
      if (selector === "#league-teams-current") return currentButton;
      if (selector === "#league-teams-options") return menu;
      if (selector === ".league-teams-picker") return picker;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-league-step]") return stepButtons;
      if (selector === "[data-league-option]") return options;
      return [];
    },
  };
  const documentEvents = {};
  const leagues = [
    { id: "league-1", name: "Alpha League", season: "2026/2027", clubCount: 2 },
    { id: "league-2", name: "Beta League", season: "2025/2026", clubCount: 1 },
  ];
  const clubs = {
    "league-1": [
      { id: "club-1", name: "<FC Alpha>", playerCount: 0 },
      { id: "club-2", name: "Beta FC", playerCount: 10 },
    ],
    "league-2": [{ id: "club-3", name: "Gamma FC", playerCount: 0 }],
  };
  const context = vm.createContext({
    app,
    document: { addEventListener: (type, listener) => { documentEvents[type] = listener; } },
    hideTopBar() {},
    esc: (value) => String(value).replace(/[&<>"]/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
    })[char]),
    clubEmblemMap: { clubs: { "club-2": { emblemPath: "/club-emblems/22.png", teamId: "22", matchMethod: "exact-name" } } },
    console,
    encodeURIComponent,
    apiGet: async (path) => {
      calls.push(path);
      if (path === "/api/leagues") return leagues;
      const id = /api\/leagues\/([^/]+)\//.exec(path)?.[1];
      return clubs[id] || [];
    },
  });
  vm.runInContext(pageCode, context);
  return {
    app,
    calls,
    context,
    getButtons: () => stepButtons,
    getOptions: () => options,
    getCurrentButton: () => currentButton,
    getMenu: () => menu,
    getList: () => list,
    documentEvents,
  };
}

test("League Teams lists clubs and allows choosing a league from a custom dropdown", async () => {
  const page = createPage();
  await vm.runInContext("renderLeagueTeams()", page.context);
  assert.match(page.app.innerHTML, /Alpha League/);
  assert.match(page.app.innerHTML, /aria-haspopup="listbox"/);
  assert.match(page.app.innerHTML, /role="listbox"/);
  assert.match(page.app.innerHTML, /role="option"/);
  assert.doesNotMatch(page.app.innerHTML, /<select\b/);
  assert.match(page.getList().innerHTML, /&lt;FC Alpha&gt;/);
  assert.match(page.getList().innerHTML, /Club ID: <code>club-1<\/code>/);
  assert.match(page.getList().innerHTML, /Missing emblem/);
  assert.match(page.getList().innerHTML, /Logo ID: <code>22<\/code>/);
  assert.deepEqual(page.calls, ["/api/leagues", "/api/leagues/league-1/clubs?includeEmpty=1"]);

  page.getCurrentButton().onclick();
  assert.equal(page.getMenu().hidden, false);
  assert.equal(page.getCurrentButton().getAttribute("aria-expanded"), "true");
  assert.equal(page.getOptions()[0].focused, true);

  page.getMenu().onkeydown({
    key: "ArrowDown",
    target: page.getOptions()[0],
    preventDefault() {},
  });
  assert.equal(page.getOptions()[1].focused, true);
  page.getMenu().onkeydown({
    key: "Enter",
    target: page.getOptions()[1],
    preventDefault() {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(page.app.innerHTML, /Beta League/);
  assert.match(page.getList().innerHTML, /Club ID: <code>club-3<\/code>/);
  assert.deepEqual(page.calls[2], "/api/leagues/league-2/clubs?includeEmpty=1");

  await page.getButtons()[0].onclick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(page.app.innerHTML, /Alpha League/);
});
