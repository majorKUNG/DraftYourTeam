import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { importAssignments, normalizeRows } from "../scripts/import-league-mapping.js";

function worksheetWithRows(rows) {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("League mapping");
  for (const row of rows) {
    worksheet.addRow(row);
  }
  return worksheet;
}

test("reads common spreadsheet headers and ignores blank rows", () => {
  const worksheet = worksheetWithRows([
    ["Edition", "League name", "Team"],
    ["FIFA 15", "Premier League", "Arsenal"],
    [null, null, null],
  ]);

  const assignments = normalizeRows(worksheet);
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].season, "FIFA 15");
  assert.equal(assignments[0].leagueName, "Premier League");
  assert.equal(assignments[0].clubName, "Arsenal");
});

test("rejects a club assigned to conflicting leagues in the same edition", () => {
  const worksheet = worksheetWithRows([
    ["season", "league", "club"],
    ["FIFA 15", "Premier League", "Arsenal"],
    ["FIFA 15", "Championship", "Arsenal"],
  ]);

  assert.throws(
    () => normalizeRows(worksheet),
    /club is assigned to both "Premier League" and "Championship"/,
  );
});

test("dry-run reports unique league, club, and season counts", async () => {
  const worksheet = worksheetWithRows([
    ["season", "league", "club"],
    ["FIFA 15", "Premier League", "Arsenal"],
    ["FIFA 15", "Premier League", "Chelsea"],
    ["FIFA 16", "Premier League", "Arsenal"],
  ]);

  const result = await importAssignments(normalizeRows(worksheet), true);
  assert.deepEqual(result, {
    clubs: 3,
    leagues: 2,
    seasons: 2,
    dryRun: true,
  });
});
