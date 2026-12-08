-- CreateTable
CREATE TABLE "PartyGame" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roomCode" TEXT NOT NULL,
    "leagueName" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "formation" TEXT NOT NULL,
    "standings" TEXT NOT NULL,
    "userTeams" TEXT NOT NULL,
    "completedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "PartyGame_roomCode_key" ON "PartyGame"("roomCode");

-- CreateIndex
CREATE INDEX "PartyGame_completedAt_idx" ON "PartyGame"("completedAt");
