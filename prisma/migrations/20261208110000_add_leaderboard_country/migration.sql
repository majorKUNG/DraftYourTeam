BEGIN;

ALTER TABLE "User" ADD COLUMN "country" TEXT;

UPDATE "User"
SET "country" = (
  SELECT trim(json_extract(manager.value, '$.country'))
  FROM "HistoricalPartyParticipant" AS participant
  JOIN "PartyGame" AS game ON game."id" = participant."gameId"
  JOIN json_each(game."standings") AS manager
  WHERE participant."userId" = "User"."id"
    AND json_extract(manager.value, '$.isManager') = 1
    AND json_extract(manager.value, '$.name') = participant."managerName"
    AND trim(json_extract(manager.value, '$.country')) IN
      ('Sweden', 'England', 'Spain', 'Italy', 'Germany', 'France', 'Brazil',
       'Argentina', 'Netherlands', 'Portugal', 'Norway', 'Denmark', 'USA', 'Other')
  ORDER BY game."completedAt" DESC, game."id" DESC
  LIMIT 1
);

COMMIT;
