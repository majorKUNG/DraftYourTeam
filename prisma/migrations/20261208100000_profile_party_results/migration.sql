BEGIN;

ALTER TABLE "CompletedDraft" ADD COLUMN "partyHighest" BOOLEAN;
ALTER TABLE "CompletedDraft" ADD COLUMN "legacyPartyStats" BOOLEAN NOT NULL DEFAULT false;

-- Existing party drafts cannot be reliably linked to saved games.
UPDATE "CompletedDraft" SET "legacyPartyStats" = true WHERE "mode" = 'party';

CREATE TABLE "HistoricalPartyParticipant" (
  "gameId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "managerName" TEXT NOT NULL,
  PRIMARY KEY ("gameId", "userId"),
  FOREIGN KEY ("gameId") REFERENCES "PartyGame" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "HistoricalPartyParticipant_userId_idx" ON "HistoricalPartyParticipant"("userId");

-- Match only accounts that exist now and games without ambiguous manager names.
INSERT INTO "HistoricalPartyParticipant" ("gameId", "userId", "managerName")
SELECT game."id", user."id", json_extract(manager.value, '$.name')
FROM "PartyGame" AS game, json_each(game."standings") AS manager
JOIN "User" AS user ON user."usernameNormalized" = lower(trim(json_extract(manager.value, '$.name')))
WHERE json_extract(manager.value, '$.isManager') = 1
  AND NOT EXISTS (
    SELECT 1 FROM json_each(game."standings") AS other
    WHERE json_extract(other.value, '$.isManager') = 1
    GROUP BY lower(trim(json_extract(other.value, '$.name')))
    HAVING count(*) > 1
  );

COMMIT;
