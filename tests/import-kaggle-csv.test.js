import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRows, optionsFromArguments } from "../scripts/import-kaggle-csv.js";

test("normalizes FIFA 20 source columns into season-tagged player records", () => {
  const row = {
    sofifa_id: "20801",
    short_name: "Cristiano Ronaldo",
    long_name: "Cristiano Ronaldo dos Santos Aveiro",
    overall: "93",
    nationality: "Portugal",
    club: "Juventus",
    player_positions: "ST, LW",
    pace: "90",
    shooting: "93",
    passing: "82",
    dribbling: "89",
    defending: "35",
    physic: "78",
  };
  const player = normalizeRows(
    [row],
    Object.keys(row),
    "2020/2021",
  )[0];

  assert.equal(player.externalId, "20801");
  assert.equal(player.name, "Cristiano Ronaldo");
  assert.equal(player.season, "2020/2021");
  assert.equal(player.overallRating, 93);
  assert.equal(player.position, "ST, LW");
  assert.equal(player.pace, 90);
  assert.equal(player.physicality, 78);
});

test("parses an explicit season and unmapped-club option", () => {
  assert.deepEqual(
    optionsFromArguments([
      "players_20.csv",
      "--season",
      "2020/2021",
      "--allow-unmapped",
    ]),
    {
      csvPath: "players_20.csv",
      options: { season: "2020/2021", allowUnmapped: true },
    },
  );
});
