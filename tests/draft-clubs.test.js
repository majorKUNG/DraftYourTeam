import assert from "node:assert/strict";
import test from "node:test";
import { eligibleDraftClubs } from "../draft-clubs.js";

test("clubs remain eligible for two offers, then are excluded", () => {
  const clubs = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(eligibleDraftClubs(clubs, ["a", "b", "a"]).map(club => club.id), ["b", "c"]);
  assert.deepEqual(eligibleDraftClubs(clubs, ["a", "a", "a", "b", "b"]).map(club => club.id), ["c"]);
});
