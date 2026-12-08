CREATE TABLE "CompletedDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CompletedDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "CompletedDraft_userId_draftId_key" ON "CompletedDraft"("userId", "draftId");
CREATE INDEX "CompletedDraft_userId_mode_idx" ON "CompletedDraft"("userId", "mode");
