import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
const escapeCode = source.slice(source.indexOf("const esc="), source.indexOf("const flagForCode="));
const headingCode = source.slice(source.indexOf("const clubBadge="), source.indexOf("const playerCache="));
const context = vm.createContext({ clubEmblemMap: { clubs: { mapped: { emblemPath: "/club-emblems/1.png" } } } });
vm.runInContext(`${escapeCode}\n${headingCode}`, context);

test("the mobile pick heading uses the club badge and escapes the club name", () => {
  const html = vm.runInContext(`draftPickHeading({id:"mapped",name:"Team <United>"})`, context);
  assert.match(html, /draft-pick-from"> from <\/span>.*\/club-emblems\/1\.png/);
  assert.match(html, /Team &lt;United&gt;/);
});

test("the pick heading still names clubs without a mapped badge", () => {
  const html = vm.runInContext(`draftPickHeading({id:"missing",name:"Other Club"})`, context);
  assert.match(html, /Other Club/);
  assert.doesNotMatch(html, /<img/);
});

test("selecting and cancelling a player still controls the highlighted positions", () => {
  const slot = { dataset: { slotIndex: "0" } };
  const pitch = { outerHTML: "" };
  const app = {
    querySelector: selector => selector === ".pitch" ? pitch : null,
    querySelectorAll: () => [slot],
  };
  const selectionCode = source.slice(source.indexOf("function showSlotSelection("), source.indexOf("function confirmOutOfPosition("));
  const selectionContext = vm.createContext({
    app,
    team: { slots: [] },
    player: { name: "Player", position: "ST" },
    pitchHTML: (team, player, outOfPosition) => player ? `player selected ${outOfPosition}` : "selection cleared",
    compatibleSlotIndexes: () => [0],
    fallbackSlotIndexes: () => [0],
  });
  vm.runInContext(selectionCode, selectionContext);

  vm.runInContext("showSlotSelection(team, player, index => { globalThis.chosen = index })", selectionContext);
  assert.equal(pitch.outerHTML, "player selected false");
  slot.onclick();
  assert.equal(selectionContext.chosen, 0);

  vm.runInContext("showSlotSelection(team, player, () => {}, true)", selectionContext);
  assert.equal(pitch.outerHTML, "player selected true");
  assert.equal(typeof slot.onclick, "function");

  vm.runInContext("showSlotSelection(team, null, null)", selectionContext);
  assert.equal(pitch.outerHTML, "selection cleared");
});
