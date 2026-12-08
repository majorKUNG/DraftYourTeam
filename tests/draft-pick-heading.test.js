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
  assert.match(html, /from .*\/club-emblems\/1\.png/);
  assert.match(html, /Team &lt;United&gt;/);
});

test("the pick heading still names clubs without a mapped badge", () => {
  const html = vm.runInContext(`draftPickHeading({id:"missing",name:"Other Club"})`, context);
  assert.match(html, /Other Club/);
  assert.doesNotMatch(html, /<img/);
});
