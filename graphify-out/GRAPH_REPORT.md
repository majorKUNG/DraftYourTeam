# Graph Report - DraftYourTeam  (2026-12-14)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 404 nodes · 865 edges · 18 communities (14 shown, 4 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 53 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `9d7268ae`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- package.json
- ref_node_assert
- createPartyRoomService
- api-server.js
- import-kaggle-csv.js
- "User"
- party-game-service.test.js
- "Player"
- auth-service.js
- matchday-table.test.js
- createAuthService
- achievement-popups.test.js
- champions-league.js
- 20261209100000_add_solo_games/migration.sql

## God Nodes (most connected - your core abstractions)
1. `createPartyRoomService()` - 41 edges
2. `PartyRoomError` - 29 edges
3. `createAuthService()` - 21 edges
4. `AuthError` - 20 edges
5. `slotsFor()` - 16 edges
6. `authenticatedRoom()` - 15 edges
7. `snapshot()` - 14 edges
8. `"Player"` - 13 edges
9. `scripts` - 12 edges
10. `PartyGameError` - 11 edges

## Surprising Connections (you probably didn't know these)
- `createLeague()` --indirect_call--> `simulateMatch()`  [INFERRED]
  tests/matchday-table.test.js → score-simulation.js
- `createHarness()` --indirect_call--> `leagueAchievements()`  [INFERRED]
  tests/achievement-popups.test.js → achievement-rules.js
- `createHarness()` --indirect_call--> `leagueIdFromAchievement()`  [INFERRED]
  tests/achievement-popups.test.js → achievement-rules.js
- `createHarness()` --indirect_call--> `recordGuestCompletedDraft()`  [INFERRED]
  tests/achievement-popups.test.js → achievement-rules.js
- `fixture()` --calls--> `createPushService()`  [EXTRACTED]
  tests/push-service.test.js → push-service.js

## Import Cycles
- None detected.

## Communities (18 total, 4 thin omitted)

### Community 0 - "package.json"
Cohesion: 0.05
Nodes (44): dependencies, better-sqlite3@^13.2.0, csv-parse@^7.0.3, dotenv@^18.0.10, flag-icons@^7.6.0, i18n-iso-countries@^7.14.0, @prisma/adapter-better-sqlite3@^7.10.1, @prisma/client@^7.10.1 (+36 more)

### Community 1 - "ref_node_assert"
Cohesion: 0.07
Nodes (10): eligibleDraftClubs(), optionsFromArguments(), context, escapeCode, headingCode, pageCode, applyCode, spinnerCode (+2 more)

### Community 2 - "createPartyRoomService"
Cohesion: 0.17
Nodes (37): compatibleSlotIndexes(), createPartyRoomService(), acceptInvitation(), advanceRound(), authenticatedRoom(), availableLeagues(), chooseLeague(), completeDraft() (+29 more)

### Community 3 - "api-server.js"
Cohesion: 0.10
Nodes (24): adapter, auth, authCookie(), authTokenFromRequest(), handleRequest(), partyGames, partyRooms, port (+16 more)

### Community 4 - "import-kaggle-csv.js"
Cohesion: 0.16
Nodes (23): exceljs, attributeFor(), clean(), codeForLeague(), importPlayers(), keyForLeague(), keyForName(), nameFor() (+15 more)

### Community 5 - ""User""
Cohesion: 0.11
Nodes (24): "SavedDraftProgress", SavedDraftProgress_userId_key, "User", User_usernameNormalized_key, "UserSession", UserSession_expiresAt_idx, UserSession_tokenHash_key, UserSession_userId_idx (+16 more)

### Community 6 - "party-game-service.test.js"
Cohesion: 0.12
Nodes (13): boundedInteger(), boundedRating(), createGameService(), get(), list(), record(), createPartyGameService(), createSoloGameService() (+5 more)

### Community 7 - ""Player""
Cohesion: 0.12
Nodes (26): "Club", Club_leagueId_idx, Club_leagueId_name_key, "League", League_code_key, League_countryCode_idx, "Player", Player_externalId_key (+18 more)

### Community 8 - "auth-service.js"
Cohesion: 0.12
Nodes (19): draftStatsSelection, historicalStatsSelection, LEADERBOARD_METRICS, PROFILE_COUNTRIES, CHAMPIONS_LEAGUE_DIFFICULTIES, CHAMPIONS_LEAGUE_ID, CHAMPIONS_LEAGUE_SEASON, championsLeagueDraftClubs() (+11 more)

### Community 9 - "matchday-table.test.js"
Cohesion: 0.12
Nodes (23): ties(), fallbackSlotIndexes(), FORMATION_POSITIONS, POSITION_COORDINATES, POSITION_GROUP_BY_CODE, POSITION_GROUPS, positionCodes(), slotsFor() (+15 more)

### Community 10 - "createAuthService"
Cohesion: 0.16
Nodes (25): accountStatistics(), AuthError, createAuthService(), authenticate(), createSession(), getDraftProgress(), getLeaderboard(), getProfile() (+17 more)

### Community 11 - "achievement-popups.test.js"
Cohesion: 0.17
Nodes (15): ACHIEVEMENTS, championsLeagueWinAchievement(), codes, highestPartyPlacement(), isAchievementCode(), leagueAchievementCode(), leagueAchievements(), leagueIdFromAchievement() (+7 more)

### Community 12 - "champions-league.js"
Cohesion: 0.26
Nodes (12): associationConflicts(), drawLeaguePhase(), FIXTURES, ORIENTED_FIXTURES, orientFixtures(), visit(), pairsFor(), pair() (+4 more)

### Community 13 - "20261209100000_add_solo_games/migration.sql"
Cohesion: 0.83
Nodes (3): "SoloGame", SoloGame_completedAt_idx, SoloGame_draftId_key

## Knowledge Gaps
- **4 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `createPartyRoomService()` connect `createPartyRoomService` to `auth-service.js`, `ref_node_assert`, `api-server.js`, `matchday-table.test.js`?**
  _High betweenness centrality (0.107) - this node is a cross-community bridge._
- **Are the 18 inferred relationships involving `createPartyRoomService()` (e.g. with `acceptInvitation()` and `chooseLeague()`) actually correct?**
  _`createPartyRoomService()` has 18 INFERRED edges - model-reasoned connections that need verification._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.05365402405180388 - nodes in this community are weakly interconnected._
- **Why does `dotenv` connect `package.json` to `api-server.js`, `import-kaggle-csv.js`?**
  _High betweenness centrality (0.059) - this node is a cross-community bridge._
- **Are the 15 inferred relationships involving `createAuthService()` (e.g. with `authenticate()` and `clearDraftProgress()`) actually correct?**
  _`createAuthService()` has 15 INFERRED edges - model-reasoned connections that need verification._
- **Should `ref_node_assert` be split into smaller, more focused modules?**
  _Cohesion score 0.06866002214839424 - nodes in this community are weakly interconnected._
- **Why does `@prisma/adapter-better-sqlite3` connect `package.json` to `api-server.js`, `import-kaggle-csv.js`?**
  _High betweenness centrality (0.054) - this node is a cross-community bridge._