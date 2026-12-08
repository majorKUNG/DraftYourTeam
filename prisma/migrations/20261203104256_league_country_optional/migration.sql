-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_League" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "countryCode" TEXT
);
INSERT INTO "new_League" ("code", "countryCode", "id", "name") SELECT "code", "countryCode", "id", "name" FROM "League";
DROP TABLE "League";
ALTER TABLE "new_League" RENAME TO "League";
CREATE UNIQUE INDEX "League_code_key" ON "League"("code");
CREATE INDEX "League_countryCode_idx" ON "League"("countryCode");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
