import "dotenv/config";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

function clean(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("result" in value) return clean(value.result);
    if ("text" in value) return clean(value.text);
    if ("richText" in value) {
      return value.richText.map((item) => item.text ?? "").join("").trim();
    }
  }
  return String(value).trim();
}

function keyForName(value) {
  return clean(value).replace(/\s+/g, " ").toLowerCase();
}

function keyForClub(season, name) {
  return `${season}\u0000${keyForName(name)}`;
}

function codeForLeague(value) {
  const slug = clean(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return `fc27-${slug}`;
}

function canonicalHeader(value) {
  const key = clean(value)
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const aliases = {
    edition: "season",
    year: "season",
    league_name: "league",
    club_name: "club",
    team: "club",
    team_name: "club",
  };
  return aliases[key] || key;
}

function normalizeRows(worksheet) {
  const headerRow = worksheet.getRow(1);
  const headers = new Map();
  headerRow.eachCell((cell, columnNumber) => {
    const header = canonicalHeader(cell.value);
    if (!header) return;
    if (headers.has(header)) {
      throw new Error(`The worksheet has duplicate "${header}" columns.`);
    }
    headers.set(header, columnNumber);
  });

  const missingHeaders = ["season", "league", "club"].filter(
    (header) => !headers.has(header),
  );
  if (missingHeaders.length) {
    throw new Error(
      `The worksheet is missing required columns: ${missingHeaders.join(", ")}.`,
    );
  }

  const assignments = [];
  const seenClubs = new Map();
  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const assignment = {
      season: clean(row.getCell(headers.get("season")).value).replace(
        /\s+/g,
        " ",
      ),
      leagueName: clean(row.getCell(headers.get("league")).value),
      clubName: clean(row.getCell(headers.get("club")).value),
      countryCode: headers.has("country_code")
        ? clean(row.getCell(headers.get("country_code")).value)
        : "",
      rowNumber,
    };

    if (!assignment.season && !assignment.leagueName && !assignment.clubName) {
      continue;
    }
    for (const field of ["season", "leagueName", "clubName"]) {
      if (!assignment[field]) {
        const label = {
          season: "season",
          leagueName: "league",
          clubName: "club",
        }[field];
        throw new Error(`Row ${rowNumber}: ${label} is required.`);
      }
    }

    const key = keyForClub(assignment.season, assignment.clubName);
    const previous = seenClubs.get(key);
    if (previous) {
      const detail =
        keyForName(previous.leagueName) === keyForName(assignment.leagueName)
          ? "duplicate club assignment"
          : `club is assigned to both "${previous.leagueName}" and "${assignment.leagueName}"`;
      throw new Error(
        `Row ${rowNumber}: ${detail} for "${assignment.clubName}" in ${assignment.season} (first seen on row ${previous.rowNumber}).`,
      );
    }
    seenClubs.set(key, assignment);
    assignments.push(assignment);
  }

  if (!assignments.length) {
    throw new Error("The worksheet contains no league-to-club assignments.");
  }

  return assignments;
}

async function readAssignments(workbookPath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(resolve(workbookPath));
  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new Error("The workbook does not contain a worksheet.");
  }
  return normalizeRows(worksheet);
}

async function importAssignments(assignments, dryRun = false) {
  const seasons = [...new Set(assignments.map((item) => item.season))];
  const leagueKeys = new Map();
  const codesBySeason = new Map();

  for (const assignment of assignments) {
    const key = `${assignment.season}\u0000${keyForName(assignment.leagueName)}`;
    const code = codeForLeague(assignment.leagueName);
    const codeKey = `${assignment.season}\u0000${code.toLowerCase()}`;
    const existingName = codesBySeason.get(codeKey);
    if (
      existingName &&
      keyForName(existingName) !== keyForName(assignment.leagueName)
    ) {
      throw new Error(
        `League names "${existingName}" and "${assignment.leagueName}" use the same code "${code}" in ${assignment.season}.`,
      );
    }
    codesBySeason.set(codeKey, assignment.leagueName);

    const existing = leagueKeys.get(key);
    if (existing && existing.code !== code) {
      throw new Error(
        `League "${assignment.leagueName}" has inconsistent codes in ${assignment.season}.`,
      );
    }
    leagueKeys.set(key, {
      season: assignment.season,
      name: assignment.leagueName,
      code,
      countryCode: assignment.countryCode || null,
    });
  }

  if (dryRun) {
    return {
      clubs: assignments.length,
      leagues: leagueKeys.size,
      seasons: seasons.length,
      dryRun: true,
    };
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set. Check the project .env file.");
  }

  const { PrismaClient } = await import("../generated/prisma/client.ts");
  const adapter = new PrismaBetterSqlite3({ url: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter });
  try {
    await prisma.$transaction(
      async (tx) => {
        const leagueIds = new Map();
        for (const [key, league] of leagueKeys) {
          const record = await tx.league.upsert({
            where: {
              code_season: { code: league.code, season: league.season },
            },
            create: {
              code: league.code,
              name: league.name,
              season: league.season,
              countryCode: league.countryCode,
            },
            update: {
              name: league.name,
              ...(league.countryCode ? { countryCode: league.countryCode } : {}),
            },
            select: { id: true },
          });
          leagueIds.set(key, record.id);
        }

        const existingClubs = await tx.club.findMany({
          where: { league: { season: { in: seasons } } },
          select: {
            id: true,
            name: true,
            leagueId: true,
            league: { select: { season: true } },
          },
        });
        const clubsBySeasonAndName = new Map();
        for (const club of existingClubs) {
          const key = keyForClub(club.league.season, club.name);
          const matches = clubsBySeasonAndName.get(key) || [];
          matches.push(club);
          clubsBySeasonAndName.set(key, matches);
        }

        for (const assignment of assignments) {
          const leagueKey = `${assignment.season}\u0000${keyForName(assignment.leagueName)}`;
          const clubKey = keyForClub(assignment.season, assignment.clubName);
          const matches = clubsBySeasonAndName.get(clubKey) || [];
          if (matches.length > 1) {
            throw new Error(
              `The database has multiple records for "${assignment.clubName}" in ${assignment.season}; resolve those duplicates before importing.`,
            );
          }

          if (matches.length === 1) {
            await tx.club.update({
              where: { id: matches[0].id },
              data: {
                name: assignment.clubName,
                leagueId: leagueIds.get(leagueKey),
              },
            });
            continue;
          }

          await tx.club.create({
            data: {
              name: assignment.clubName,
              leagueId: leagueIds.get(leagueKey),
            },
          });
        }
      },
      { timeout: 120_000 },
    );

    return {
      clubs: assignments.length,
      leagues: leagueKeys.size,
      seasons: seasons.length,
      dryRun: false,
    };
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const workbookPath = process.argv[2];
  if (!workbookPath) {
    throw new Error(
      'Usage: npm run db:import:leagues -- "C:\\path\\to\\league-mapping.xlsx" [--dry-run]',
    );
  }

  const assignments = await readAssignments(workbookPath);
  const result = await importAssignments(
    assignments,
    process.argv.includes("--dry-run"),
  );
  console.log(
    `${result.dryRun ? "Validated" : "Imported"} ${result.clubs} club assignments across ${result.leagues} leagues and ${result.seasons} seasons.`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(`League mapping import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

export { importAssignments, normalizeRows };
