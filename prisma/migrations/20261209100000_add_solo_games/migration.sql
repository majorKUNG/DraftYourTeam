CREATE TABLE "SoloGame" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "draftId" TEXT NOT NULL,
    "leagueName" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "formation" TEXT NOT NULL,
    "standings" TEXT NOT NULL,
    "userTeams" TEXT NOT NULL,
    "completedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "SoloGame_draftId_key" ON "SoloGame"("draftId");
CREATE INDEX "SoloGame_completedAt_idx" ON "SoloGame"("completedAt");
