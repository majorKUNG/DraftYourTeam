-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_League" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "season" TEXT NOT NULL DEFAULT '2026/2027',
    "countryCode" TEXT
);
INSERT INTO "new_League" ("code", "countryCode", "id", "name") SELECT "code", "countryCode", "id", "name" FROM "League";
DROP TABLE "League";
ALTER TABLE "new_League" RENAME TO "League";
CREATE INDEX "League_countryCode_idx" ON "League"("countryCode");
CREATE INDEX "League_season_idx" ON "League"("season");
CREATE UNIQUE INDEX "League_code_season_key" ON "League"("code", "season");
CREATE TABLE "new_Player" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "externalId" TEXT,
    "season" TEXT NOT NULL DEFAULT '2026/2027',
    "name" TEXT NOT NULL,
    "nationalityCode" TEXT,
    "position" TEXT,
    "overallRating" INTEGER,
    "pace" INTEGER,
    "shooting" INTEGER,
    "passing" INTEGER,
    "dribbling" INTEGER,
    "defending" INTEGER,
    "physicality" INTEGER,
    "clubId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Player_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "Club" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Player" ("clubId", "createdAt", "defending", "dribbling", "externalId", "id", "name", "nationalityCode", "overallRating", "pace", "passing", "physicality", "position", "shooting", "updatedAt") SELECT "clubId", "createdAt", "defending", "dribbling", "externalId", "id", "name", "nationalityCode", "overallRating", "pace", "passing", "physicality", "position", "shooting", "updatedAt" FROM "Player";
DROP TABLE "Player";
ALTER TABLE "new_Player" RENAME TO "Player";
CREATE INDEX "Player_name_idx" ON "Player"("name");
CREATE INDEX "Player_nationalityCode_idx" ON "Player"("nationalityCode");
CREATE INDEX "Player_position_idx" ON "Player"("position");
CREATE INDEX "Player_overallRating_idx" ON "Player"("overallRating");
CREATE INDEX "Player_season_idx" ON "Player"("season");
CREATE UNIQUE INDEX "Player_externalId_season_key" ON "Player"("externalId", "season");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
