import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const lobbyCode = source.slice(
  source.indexOf("function renderPartyLobby(room){"),
  source.indexOf("async function loadPartyLeague(room){"),
);

test("party rooms heading places Create Room on the right and keeps both actions", () => {
  const code = source.slice(source.indexOf("function partyRoomsPage(){"), source.indexOf("async function refreshPartyRooms(){"));
  for (const saved of [null, { code: "ABC123" }]) {
    const content = { innerHTML: "" }, create = {}, resume = {};
    let destination = "";
    const context = vm.createContext({
      readPartySession: () => saved,
      esc: value => String(value),
      $: selector => ({ "#league-content": content, "#create-room": create, "#resume-room": saved ? resume : null }[selector]),
      showCreateRoom: () => { destination = "create"; },
      resumeSavedPartyRoom: () => { destination = "resume"; },
    });
    vm.runInContext(code, context);
    vm.runInContext("partyRoomsPage()", context);
    assert.match(content.innerHTML, /<div class="room-page-heading party-rooms-heading"><h2>Party Rooms<\/h2><button id="create-room">Create room<\/button><\/div>/);
    create.onclick();
    assert.equal(destination, "create");
    if (saved) {
      resume.onclick();
      assert.equal(destination, "resume");
    }
  }
});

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
    wirePartyInviteSearch: () => () => {},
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

test("the host can invite a user above the selected league", () => {
  const html = renderLobby("bundesliga");
  assert.match(html, /<label class="eyebrow" for="party-invite-username">INVITE USER<\/label>/);
  assert.ok(html.indexOf("party-invite-form") < html.indexOf("SELECTED LEAGUE"));
});

test("username suggestions start at one character, ignore stale results and support keyboard selection", async () => {
  const code = source.slice(source.indexOf("function wirePartyInviteSearch(room){"), source.indexOf("function renderPartyLobby(room){"));
  const attributes = {};
  const input = {
    value: "", isConnected: true,
    setAttribute: (name, value) => { attributes[name] = value; },
    removeAttribute: name => { delete attributes[name]; },
    focus() {},
  };
  const renderedOptions = [{ setAttribute() {}, scrollIntoView() {} }];
  const list = {
    hidden: true, innerHTML: "",
    querySelectorAll: () => renderedOptions,
    querySelector: () => renderedOptions[0],
    contains: () => true,
  };
  const status = { textContent: "" };
  const requests = [], timers = new Map();
  let nextTimer = 0;
  const context = vm.createContext({
    S: { partyToken: "host-token" },
    $: selector => ({ "#party-invite-username": input, "#party-invite-options": list, "#party-invite-status": status }[selector]),
    esc: value => String(value),
    setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    apiGet: (path, token) => new Promise(resolve => requests.push({ path, token, resolve })),
  });
  vm.runInContext(code, context);
  vm.runInContext('wirePartyInviteSearch({code:"ABC123"})', context);
  input.value = "a";
  input.oninput();
  const firstTimer = timers.get(nextTimer); timers.delete(nextTimer); const firstPending = firstTimer();
  assert.equal(requests[0].path, "/api/rooms/ABC123/invite-users?q=a");
  assert.equal(requests[0].token, "host-token");
  input.value = "an";
  input.oninput();
  const secondTimer = timers.get(nextTimer); timers.delete(nextTimer); const secondPending = secondTimer();
  requests[1].resolve([{ username: "Anna" }]);
  await secondPending;
  assert.match(list.innerHTML, /Anna/);
  assert.equal(attributes["aria-expanded"], "true");
  requests[0].resolve([{ username: "Alice" }]);
  await firstPending;
  assert.doesNotMatch(list.innerHTML, /Alice/);
  const event = key => ({ key, preventDefault() { this.prevented = true; } });
  const arrow = event("ArrowDown"); input.onkeydown(arrow);
  assert.equal(attributes["aria-activedescendant"], "party-invite-option-0");
  const enter = event("Enter"); input.onkeydown(enter);
  assert.equal(enter.prevented, true);
  assert.equal(input.value, "Anna");
  assert.equal(list.hidden, true);
});

test("notification links wait for sign-in and join the invited room", async () => {
  const acceptCode = source.slice(source.indexOf("async function acceptPartyInvitation(id){"), source.indexOf("async function prepareInviteNotifications(){"));
  const homeCode = source.slice(source.indexOf("async function showHomeFromSession(){"), source.indexOf("async function loadSavedDraftOffer(){"));
  const id = "1ed545b5-75a1-4ad0-9aae-00424bc4af11";
  const status = { textContent: "" };
  let signedIn = false, joined = null, cleanedUrl = null;
  const context = vm.createContext({
    account: null, pendingInvitation: id, user: { country: "Norway" }, DB: { leagues: [] }, S: {},
    location: { href: `https://majorazo.se/?invite=${id}` }, URL,
    history: { replaceState: (_state, _title, url) => { cleanedUrl = String(url); } },
    restoreAccountSession: async () => { context.account = signedIn ? { username: "Recipient" } : null; return ""; },
    home: message => { context.message = message; },
    $: selector => selector === "#home-message" ? status : null,
    apiGet: async () => [{ id: "league", clubCount: 12 }],
    apiPost: async (path, body) => {
      assert.equal(path, `/api/invitations/${id}/accept`);
      assert.equal(body.country, "Norway");
      return { token: "room-token", room: { code: "ABC123" } };
    },
    enterPartyRoom: async (...args) => { joined = args; },
  });
  vm.runInContext(`${acceptCode}\n${homeCode}`, context);
  await vm.runInContext("showHomeFromSession()", context);
  assert.match(context.message, /Sign in/);
  assert.equal(joined, null);
  signedIn = true;
  await vm.runInContext("showHomeFromSession()", context);
  assert.equal(joined[0], "ABC123");
  assert.equal(joined[1], "room-token");
  assert.equal(context.pendingInvitation, null);
  assert.equal(cleanedUrl, "https://majorazo.se/");
});

test("an unsuccessful invitation keeps the notification link for another account", async () => {
  const code = source.slice(source.indexOf("async function acceptPartyInvitation(id){"), source.indexOf("async function prepareInviteNotifications(){"));
  const status = { textContent: "" };
  const context = vm.createContext({
    account: { username: "WrongAccount" }, pendingInvitation: "invite-id", user: {}, DB: { leagues: [] },
    $: () => status,
    apiGet: async () => [],
    apiPost: async () => { throw new Error("Invitation unavailable"); },
  });
  vm.runInContext(code, context);
  await vm.runInContext('acceptPartyInvitation("invite-id")', context);
  assert.equal(context.pendingInvitation, "invite-id");
  assert.match(status.textContent, /Invitation unavailable/);
});

test("entering or resuming a party hides the top bar", async () => {
  for (const resume of [false, true]) {
    const code = resume
      ? source.slice(source.indexOf("async function resumeSavedPartyRoom(){"), source.indexOf("async function refreshPartyRoom(){"))
      : source.slice(source.indexOf("async function enterPartyRoom("), source.indexOf("async function restoreAccountSession(){"));
    const room = { stage: "lobby", revision: 1 };
    const context = vm.createContext({
      S: {}, DB: { leagues: [] }, app: { innerHTML: "" }, partyPollTimer: null, topBarVisible: true,
      hideTopBar() { context.topBarVisible = false; },
      loadProfileStats() {}, clearInterval() {}, setInterval: () => 1,
      savePartySession: () => null,
      readPartySession: () => ({ code: "ABC123", token: "token" }),
      restoreAccountSession: async () => {},
      apiGet: async path => path === "/api/rooms/leagues" ? [] : room,
      applyPartyRoom: async value => { context.applied = value; },
      $: () => null, esc: value => String(value),
    });
    vm.runInContext(code, context);
    await vm.runInContext(resume ? "resumeSavedPartyRoom()" : 'enterPartyRoom("ABC123","token",{stage:"lobby",revision:1})', context);
    assert.equal(context.topBarVisible, false);
    assert.equal(context.applied.stage, "lobby");
  }
});

test("resuming a saved draft hides the top bar and restores home on failure", async () => {
  const code = source.slice(source.indexOf("async function resumeSavedDraft(){"), source.indexOf("async function draft(){"));
  let rejectLeagues;
  const context = vm.createContext({
    savedDraftProgress: { leagueId: "league" }, app: { innerHTML: "" }, topBarVisible: true,
    $: () => ({ disabled: false }),
    hideTopBar() { context.topBarVisible = false; },
    apiGet: () => new Promise((resolve, reject) => { rejectLeagues = reject; }),
    home(message) { context.message = message; context.topBarVisible = true; },
  });
  vm.runInContext(code, context);
  const pending = vm.runInContext("resumeSavedDraft()", context);
  assert.equal(context.topBarVisible, false);
  rejectLeagues(new Error("Unavailable"));
  await pending;
  assert.equal(context.topBarVisible, true);
  assert.match(context.message, /Could not resume saved draft: Unavailable/);
});
