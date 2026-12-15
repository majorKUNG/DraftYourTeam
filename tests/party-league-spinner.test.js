import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const spinnerCode = source.slice(
  source.indexOf("async function spinPartyLeague(room){"),
  source.indexOf("function renderPartyWaiting(room,message){"),
);
const applyCode = source.slice(
  source.indexOf("async function applyPartyRoom(room){"),
  source.indexOf("async function spinPartyLeague(room){"),
);

function createTransition(leagueMode, memberId = "host", holdTimeout = false) {
  const leagues = [
    { id: "league-a", name: "League A", season: "2025/2026", countryCode: "se" },
    { id: "league-b", name: "League B", season: "2026/2027", countryCode: "de" },
    { id: "league-c", name: "League C", season: "2027/2028", countryCode: "fr" },
  ];
  const selectedLeague = leagues[1];
  const app = { innerHTML: "" };
  const track = { style: {} };
  const rendered = [];
  const observedTransforms = [];
  const members = [{ id: "host", isHost: true }, { id: "guest", isHost: false }];
  const oldRoom = { stage: "lobby", revision: 1, members };
  const room = {
    stage: "rules",
    revision: 2,
    leagueMode,
    selectedLeague,
    members,
    memberId,
  };
  const S = {
    partyRoom: oldRoom,
    partyRevision: oldRoom.revision,
    partyKnownMemberIds: new Set(members.map(member => member.id)),
  };
  const delays = [];
  const timers = [];
  const context = vm.createContext({
    S,
    DB: { leagues },
    app,
    room,
    flagForLeague: league => `[${league.countryCode}]`,
    esc: value => String(value),
    renderPartyStage: async stage => rendered.push({ stage, html: app.innerHTML }),
    $: selector => selector === "#party-league-spin-track" ? track : null,
    requestAnimationFrame: callback => {
      observedTransforms.push(track.style.transform);
      callback();
    },
    setTimeout: (callback, delay) => {
      delays.push(delay);
      if (holdTimeout) timers.push(callback);
      else callback();
      return 1;
    },
    matchMedia: () => ({ matches: false }),
  });
  vm.runInContext(`${spinnerCode}\n${applyCode}`, context);
  return { app, context, rendered, observedTransforms, track, S, room, leagues, delays, timers };
}

test("Anarchy lobby transition spins all leagues vertically and stops at the selected league", async () => {
  const transition = createTransition("anarchy");
  await vm.runInContext("applyPartyRoom(room)", transition.context);

  assert.equal((transition.app.innerHTML.match(/party-league-spinner-item/g) || []).length, 9);
  assert.match(transition.app.innerHTML, /\[se\]<\/span><strong>League A<\/strong><span class="party-league-spinner-season">2025\/2026/);
  assert.match(transition.app.innerHTML, /\[de\]<\/span><strong>League B<\/strong><span class="party-league-spinner-season">2026\/2027/);
  assert.deepEqual(transition.observedTransforms, ["translateY(-512px)", "translateY(-512px)"]);
  assert.equal(transition.track.style.transform, "translateY(-256px)");
  assert.deepEqual(transition.rendered.map(item => item.stage.stage), ["rules"]);
  assert.match(transition.rendered[0].html, /Choosing league/);
});

test("Anarchy spinner is shown to guests for three seconds", async () => {
  const transition = createTransition("anarchy", "guest");
  await vm.runInContext("applyPartyRoom(room)", transition.context);

  assert.match(transition.app.innerHTML, /party-league-spinner/);
  assert.deepEqual(transition.delays, [3000]);
  assert.deepEqual(transition.rendered.map(item => item.stage.stage), ["rules"]);
});

test("host-selected league transition skips the Anarchy spinner", async () => {
  const transition = createTransition("host");
  await vm.runInContext("applyPartyRoom(room)", transition.context);

  assert.doesNotMatch(transition.app.innerHTML, /party-league-spinner/);
  assert.deepEqual(transition.rendered.map(item => item.stage.stage), ["rules"]);
});

test("room updates do not replace the spinner, and the latest rules state is rendered afterwards", async () => {
  const transition = createTransition("anarchy", "host", true);
  const spinning = vm.runInContext("applyPartyRoom(room)", transition.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(transition.timers.length, 1);

  transition.context.updatedRoom = { ...transition.room, revision: 3 };
  await vm.runInContext("applyPartyRoom(room)", transition.context);
  await vm.runInContext("applyPartyRoom(updatedRoom)", transition.context);
  assert.deepEqual(transition.rendered, []);
  assert.match(transition.app.innerHTML, /Choosing league/);

  transition.timers[0]();
  await spinning;
  assert.deepEqual(transition.rendered.map(item => item.stage.revision), [3]);
});

test("a later stage cancels the spinner without restoring stale rules", async () => {
  const transition = createTransition("anarchy", "guest", true);
  const spinning = vm.runInContext("applyPartyRoom(room)", transition.context);
  await new Promise(resolve => setImmediate(resolve));
  transition.context.updatedRoom = { ...transition.room, stage: "formation", revision: 3 };
  await vm.runInContext("applyPartyRoom(updatedRoom)", transition.context);

  transition.timers[0]();
  await spinning;
  assert.deepEqual(transition.rendered.map(item => item.stage.stage), ["formation"]);
});
