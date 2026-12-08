import "dotenv/config";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import countries from "i18n-iso-countries";
import enLocale from "i18n-iso-countries/langs/en.json" with { type: "json" };
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

countries.registerLocale(enLocale);

const DEFAULT_SEASON = "2026/2027";

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function keyForName(value) {
  return clean(value).replace(/\s+/g, " ").toLowerCase();
}

function keyForLeague(season, name) {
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

const nationalityAliases = {
  "antigua & barbuda": "AG",
  "bosnia herzegovina": "BA",
  "cape verde islands": "CV",
  "central african rep.": "CF",
  "china pr": "CN",
  "chinese taipei": "TW",
  "congo dr": "CD",
  curacao: "CW",
  "dr congo": "CD",
  england: "GB-ENG",
  "fyr macedonia": "MK",
  "guinea bissau": "GW",
  macau: "MO",
  holland: "NL",
  "korea dpr": "KP",
  "korea republic": "KR",
  kosovo: "XK",
  moldova: "MD",
  "northern ireland": "GB-NIR",
  "republic of ireland": "IE",
  scotland: "GB-SCT",
  "st. kitts and nevis": "KN",
  "st kitts nevis": "KN",
  "st lucia": "LC",
  "st. lucia": "LC",
  "sao tome & principe": "ST",
  "sao tome e principe": "ST",
  syria: "SY",
  "trinidad & tobago": "TT",
  wales: "GB-WLS",
};

function nationalityCodeFor(value, rowNumber) {
  const nationality = clean(value);
  if (!nationality) return null;

  const key = nationality
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
  const code =
    nationalityAliases[key] ||
    countries.getAlpha2Code(nationality, "en");
  if (!code) {
    throw new Error(
      `Row ${rowNumber}: could not map nationality "${nationality}" to a country code.`,
    );
  }

  return code.toLowerCase();
}

function positionsFor(row) {
  const rawPositions = clean(row.player_positions);
  const positions = (rawPositions
    ? rawPositions.split(",")
    : [clean(row.position), ...clean(row.alternate_positions).split(/\s+/)])
    .map((position) => position.trim().toUpperCase())
    .filter(Boolean);

  return [...new Set(positions)].join(", ") || null;
}

function seasonFor(row, seasonOverride) {
  return (
    clean(seasonOverride) ||
    clean(row.season) ||
    clean(row.year) ||
    DEFAULT_SEASON
  ).replace(
    /\s+/g,
    " ",
  );
}

function ratingFor(row, rowNumber) {
  const value = clean(row.overall_rating) || clean(row.overall);
  if (!/^\d+$/.test(value)) {
    throw new Error(`Row ${rowNumber}: overall_rating must be an integer.`);
  }

  const rating = Number(value);
  if (rating < 1 || rating > 99) {
    throw new Error(`Row ${rowNumber}: overall_rating must be between 1 and 99.`);
  }

  return rating;
}

function nameFor(row, rowNumber) {
  const name =
    clean(row.common_name) ||
    clean(row.name) ||
    clean(row.short_name) ||
    clean(row.long_name) ||
    [clean(row.first_name), clean(row.last_name)].filter(Boolean).join(" ");

  if (!name) {
    throw new Error(`Row ${rowNumber}: player name is missing.`);
  }

  return name;
}

function attributeFor(row, name, alternateName, rowNumber) {
  const value = clean(row[name]) || clean(row[alternateName]);
  if (!value) return null;
  if (!/^\d+$/.test(value)) {
    throw new Error(`Row ${rowNumber}: ${name} must be an integer.`);
  }
  return Number(value);
}

function normalizeRows(rows, headers, seasonOverride = "") {
  const missingHeaders = [];
  if (!headers.includes("player_id") && !headers.includes("sofifa_id")) {
    missingHeaders.push("player_id or sofifa_id");
  }
  if (!headers.includes("overall_rating") && !headers.includes("overall")) {
    missingHeaders.push("overall_rating or overall");
  }
  if (!headers.includes("position") && !headers.includes("player_positions")) {
    missingHeaders.push("position or player_positions");
  }
  if (!headers.includes("club")) {
    missingHeaders.push("club");
  }
  const hasNameFields =
    headers.includes("common_name") ||
    headers.includes("name") ||
    headers.includes("short_name") ||
    headers.includes("long_name") ||
    (headers.includes("first_name") && headers.includes("last_name"));

  if (missingHeaders.length > 0) {
    throw new Error(
      `CSV is missing required columns: ${missingHeaders.join(", ")}.`,
    );
  }
  if (!hasNameFields) {
    throw new Error(
      "CSV must include common_name, name, or both first_name and last_name.",
    );
  }
  if (rows.length === 0) {
    throw new Error("CSV contains no player rows.");
  }

  const seenPlayerIds = new Set();
  return rows.map((row, index) => {
    const rowNumber = index + 2;
    const externalId = clean(row.player_id) || clean(row.sofifa_id);
    if (!externalId) {
      throw new Error(`Row ${rowNumber}: player_id is missing.`);
    }
    const season = seasonFor(row, seasonOverride);
    const playerKey = `${season}\u0000${externalId}`;
    if (seenPlayerIds.has(playerKey)) {
      throw new Error(`Row ${rowNumber}: duplicate player_id "${externalId}".`);
    }
    seenPlayerIds.add(playerKey);

    return {
      externalId,
      season,
      name: nameFor(row, rowNumber),
      overallRating: ratingFor(row, rowNumber),
      nationalityCode: nationalityCodeFor(row.nationality, rowNumber),
      position: positionsFor(row),
      pace: attributeFor(row, "pace", "pace", rowNumber),
      shooting: attributeFor(row, "shooting", "shooting", rowNumber),
      passing: attributeFor(row, "passing", "passing", rowNumber),
      dribbling: attributeFor(row, "dribbling", "dribbling", rowNumber),
      defending: attributeFor(row, "defending", "defending", rowNumber),
      physicality: attributeFor(row, "physicality", "physic", rowNumber),
      clubName: clean(row.club) || null,
      leagueName: clean(row.league) || null,
    };
  });
}

async function importPlayers(csvPath, options = {}) {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set. Check the project .env file.");
  }

  const csvContents = await readFile(resolve(csvPath), "utf8");
  const parsedRows = parse(csvContents, {
    bom: true,
    columns: true,
    skip_empty_lines: true,
    trim: true,
  });
  const headers = Object.keys(parsedRows[0] ?? {});
  const players = normalizeRows(parsedRows, headers, options.season);

  const { PrismaClient } = await import("../generated/prisma/client.ts");
  const adapter = new PrismaBetterSqlite3({ url: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter });

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const seasons = [...new Set(players.map((player) => player.season))];
        const mappedClubs = await tx.club.findMany({
          where: { league: { season: { in: seasons } } },
          select: {
            name: true,
            league: { select: { name: true, season: true } },
          },
        });
        const clubMappings = new Map();
        for (const club of mappedClubs) {
          const key = keyForLeague(club.league.season, club.name);
          const matches = clubMappings.get(key) || [];
          matches.push(club);
          clubMappings.set(key, matches);
        }

        for (const player of players) {
          if (player.leagueName || !player.clubName) {
            continue;
          }

          const matches =
            clubMappings.get(keyForLeague(player.season, player.clubName)) || [];
          if (matches.length > 1) {
            throw new Error(
              `Club "${player.clubName}" in ${player.season} matches multiple leagues; resolve the mapping before importing.`,
            );
          }
          if (!matches.length) {
            if (options.allowUnmapped) continue;
            throw new Error(
              `Club "${player.clubName}" in ${player.season} has no imported league assignment; add it to the league mapping workbook, provide the league column, or use --allow-unmapped.`,
            );
          }

          player.leagueName = matches[0].league.name;
          player.clubName = matches[0].name;
        }

        const leagueNames = new Map();
        const leagueCodes = new Map();
        for (const player of players) {
          if (!player.leagueName) {
            continue;
          }

          const leagueKey = keyForLeague(player.season, player.leagueName);
          const code = codeForLeague(player.leagueName);
          const codeKey = keyForLeague(player.season, code);
          const existingName = leagueCodes.get(codeKey);
          if (
            existingName &&
            keyForName(existingName) !== keyForName(player.leagueName)
          ) {
            throw new Error(
              `League names "${existingName}" and "${player.leagueName}" produce the same league code.`,
            );
          }
          leagueNames.set(leagueKey, {
            name: player.leagueName,
            season: player.season,
          });
          leagueCodes.set(codeKey, player.leagueName);
        }

        const leagueIds = new Map();
        for (const [leagueKey, { name: leagueName, season }] of leagueNames) {
          const code = codeForLeague(leagueName);
          const league = await tx.league.upsert({
            where: { code_season: { code, season } },
            create: {
              code,
              name: leagueName,
              season,
            },
            update: { name: leagueName },
            select: { id: true },
          });
          leagueIds.set(leagueKey, league.id);
        }

        const clubIds = new Map();
        for (const player of players) {
          if (!player.clubName) {
            continue;
          }

          const leagueId = player.leagueName
            ? leagueIds.get(keyForLeague(player.season, player.leagueName))
            : null;
          const clubKey = `${leagueId ?? "no-league"}:${keyForName(player.clubName)}`;
          if (clubIds.has(clubKey)) {
            continue;
          }

          let club;
          if (leagueId) {
            club = await tx.club.upsert({
              where: {
                leagueId_name: {
                  leagueId,
                  name: player.clubName,
                },
              },
              create: {
                name: player.clubName,
                leagueId,
              },
              update: {},
              select: { id: true },
            });
          } else {
            club = await tx.club.findFirst({
              where: { name: player.clubName, leagueId: null },
              select: { id: true },
            });
            if (!club) {
              club = await tx.club.create({
                data: { name: player.clubName },
                select: { id: true },
              });
            }
          }

          clubIds.set(clubKey, club.id);
        }

        for (const player of players) {
          const leagueId = player.leagueName
            ? leagueIds.get(keyForLeague(player.season, player.leagueName))
            : null;
          const clubKey = player.clubName
            ? `${leagueId ?? "no-league"}:${keyForName(player.clubName)}`
            : null;

          await tx.player.upsert({
            where: {
              externalId_season: {
                externalId: player.externalId,
                season: player.season,
              },
            },
            create: {
              externalId: player.externalId,
              season: player.season,
              name: player.name,
              nationalityCode: player.nationalityCode,
              overallRating: player.overallRating,
              position: player.position,
              pace: player.pace,
              shooting: player.shooting,
              passing: player.passing,
              dribbling: player.dribbling,
              defending: player.defending,
              physicality: player.physicality,
              clubId: clubKey ? clubIds.get(clubKey) : null,
            },
            update: {
              season: player.season,
              name: player.name,
              nationalityCode: player.nationalityCode,
              overallRating: player.overallRating,
              position: player.position,
              pace: player.pace,
              shooting: player.shooting,
              passing: player.passing,
              dribbling: player.dribbling,
              defending: player.defending,
              physicality: player.physicality,
              clubId: clubKey ? clubIds.get(clubKey) : null,
            },
          });
        }

        const unmappedPlayers = players.filter(
          (player) => !player.leagueName && player.clubName,
        );
        return {
          clubCount: clubIds.size,
          leagueCount: leagueNames.size,
          unassignedPlayerCount: unmappedPlayers.length,
          unassignedClubCount: new Set(
            unmappedPlayers.map((player) => keyForName(player.clubName)),
          ).size,
        };
      },
      { timeout: 120_000 },
    );

    console.log(
      `Processed ${players.length} players, ${result.clubCount} clubs, and ${result.leagueCount} leagues.`,
    );
    if (result.unassignedPlayerCount) {
      console.log(
        `Left ${result.unassignedPlayerCount} players from ${result.unassignedClubCount} unmapped clubs without a league.`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

function optionsFromArguments(args) {
  const options = { season: "", allowUnmapped: false };
  let csvPath = "";
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--season") {
      options.season = args[index + 1] || "";
      if (!options.season) throw new Error("--season requires a value.");
      index += 1;
    } else if (argument === "--allow-unmapped") {
      options.allowUnmapped = true;
    } else if (argument.startsWith("--")) {
      throw new Error(`Unknown option "${argument}".`);
    } else if (!csvPath) {
      csvPath = argument;
    } else {
      throw new Error(`Unexpected argument "${argument}".`);
    }
  }
  return { csvPath, options };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { csvPath, options } = optionsFromArguments(process.argv.slice(2));
    if (!csvPath) {
      throw new Error(
        'Usage: npx tsx scripts/import-kaggle-csv.js "C:\\path\\to\\players.csv" [--season "2020/2021"] [--allow-unmapped]',
      );
    }
    await importPlayers(csvPath, options);
  } catch (error) {
    console.error(`Player import failed: ${error.message}`);
    process.exitCode = 1;
  }
}

export { importPlayers, normalizeRows, optionsFromArguments };
