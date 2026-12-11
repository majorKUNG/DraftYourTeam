import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const lobbyCode = source.slice(
  source.indexOf("function renderPartyLobby(room){"),
  source.indexOf("async function loadPartyLeague(room){"),
);

function renderLobby(leagueId) {
  const app = { innerHTML: "" };
  const room = {
    code: "ABC123",
    locked: false,
    leagueMode: "host",
    selectedLeague: {
      id: leagueId,
      name: "Bundesliga",
      season: "2026/2027",
      countryCode: "de",
    },
    members: [{ id: "host", name: "Host", country: "se", isHost: true }],
    memberId: "host",
    championsDifficulty: "all",
  };
  const elements = new Map();
  const context = vm.createContext({
    app,
    DB: { leagues: [] },
    CHAMPIONS_LEAGUE_ID: "champions-league",
    partySoundButtonHTML: () => "",
    flagForCountry: country => `[${country}]`,
    flagForLeague: league => `[${league.countryCode}]`,
    esc: value => String(value),
    championsDifficultyHTML: () => '<option value="all">All</option>',
    wirePartySoundButton: () => {},
    partyRoomAction: async () => ({}),
    applyPartyRoom: async () => {},
    clearPartySession: () => {},
    partyPollTimer: null,
    leagues: () => {},
    $: selector => {
      if (!app.innerHTML.includes(`id="${selector.slice(1)}"`)) return null;
      if (!elements.has(selector)) elements.set(selector, {});
      return elements.get(selector);
    },
  });

  vm.runInContext(lobbyCode, context);
  vm.runInContext(`renderPartyLobby(${JSON.stringify(room)})`, context);
  return app.innerHTML;
}

test("party lobby hides the draft pool unless Champions League is selected", () => {
  assert.doesNotMatch(renderLobby("bundesliga"), /DRAFT POOL|id="champions-difficulty"/);
  assert.match(renderLobby("champions-league"), /DRAFT POOL/);
});

test("party lobby shows the selected league flag before its name", () => {
  assert.match(
    renderLobby("bundesliga"),
    /SELECTED LEAGUE<\/span><div class="card">\[de\] Bundesliga · 2026\/2027<\/div>/,
  );
});
