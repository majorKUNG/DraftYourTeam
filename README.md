# Draft Day Football

## Development

Install dependencies and start the local Vite server:

```sh
npm install
npm run dev
```

The app is served at `http://localhost:5174/`; the local Prisma API runs on
port 5175 and is proxied through Vite.

### Restarting the development server

If you started the app with `npm run dev`, press **Ctrl+C** in that terminal
and run `npm run dev` again to restart both the API and Vite. To restart only
the API, stop it with **Ctrl+C** in the terminal where it is running, then run
this from the project directory:

```sh
npm run dev:api
```

The API uses port 5175, so stop the existing API process before starting
another one; otherwise the new process cannot bind to that port.

Killswitch: Use command 

Visit `http://localhost:5174/formations` to preview every formation. The page
uses the live formation definitions and refreshes through Vite when
`formation-positions.js` is saved.

### Install on a phone

Open `https://majorazo.se` on the phone. On iPhone, use Safari's Share menu
and choose **Add to Home Screen** (and **Open as Web App**, if offered). On
Android, use Chrome's menu and choose **Install app** or **Add to Home
screen**. Installation availability and wording depend on the browser.
Majorazo needs a network connection to load leagues and play; offline
navigation displays a retry page. API responses and account data are not
stored in the service worker cache.

### Party invitation notifications

The room host can search for and invite a registered username from the lobby.
Suggestions appear after typing the first character. The invitation
appears on that account's home screen even if notifications are not enabled.
Invitations belong to the named account, grant access to its private room
without the password, and stop working when the room closes, starts, expires,
or the API restarts. A full room cannot be joined.

To receive notifications while the app is closed, sign in and select **Enable
invite notifications** on each device. On iOS/iPadOS 16.4 or newer, first add
Majorazo to the Home Screen and open it there. Push requires HTTPS (localhost
also works for development), browser permission, and a configured server.
Clicking a notification opens its invitation; sign in to the invited account if
necessary. Use **Disable on this device** to opt out. Signing out alone does not
disable notifications. Different origins and installed app copies have
separate subscriptions.

To enable Web Push on the API, generate a VAPID key pair once:

```sh
npx web-push generate-vapid-keys
```

Put the public and private keys in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`
in the server's private `.env`, and set `VAPID_SUBJECT` to a contact `mailto:`
or HTTPS URL. Never commit or share the private key; retain the same key pair
across restarts and back it up securely. Apply database migrations and
regenerate the Prisma client, then restart the API. If push is not configured,
the in-app invitation list still works. The server needs outbound HTTPS access
to the relevant browser push services, including `*.push.apple.com` for Apple.
Push is best-effort; notification permissions, device connectivity and system
settings can prevent or delay delivery.

### Sharing the development server

The supplied `Caddyfile` provides a limited public proxy for `majorazo.se` and
`www.majorazo.se`, with automatic HTTPS. It only forwards the app's current
frontend routes and assets, and `/api` routes. Other paths, including the
SQLite database, are blocked. Frontend source and the API are still public:
this is not a production security boundary, and anyone on the internet can
use the app. Do not store sensitive data in this development instance.

1. Point both domains to the router's public IP in DNS.
2. Install Caddy and start `npm run dev`. Restart any older dev server first so
   Vite listens only on `127.0.0.1:5174`; the API listens on `127.0.0.1:5175`.
3. Forward TCP ports 80 and 443 in the router to this computer and allow those
   ports through Windows Firewall. Do **not** forward ports 5174 or 5175.
4. From the project directory, run `caddy run --config Caddyfile`. Keep both
   Caddy and the development server running. Caddy requires public access to
   obtain and renew its HTTPS certificates.
5. Test `https://majorazo.se` and `https://www.majorazo.se` from outside the
   home network. Carrier-grade NAT or blocked inbound ports may prevent access.

The proxy deliberately blocks new frontend paths by default. Update its
allowlist in `Caddyfile` when adding modules or assets, and verify that private
files remain inaccessible. Keep Caddy and Vite updated and back up the database.

## Database

The local database uses SQLite. Copy `.env.example` to `.env`, then run:

```sh
npm run db:migrate
npm run db:generate
npm run db:studio
```

After changing the Prisma schema, create a named migration with
`npx prisma migrate dev --name <migration-name>`, then regenerate the client.

### Club emblems

`club-emblem-map.json` maps database club IDs to emblem paths under
`public/club-emblems/`. Entries that cannot be matched confidently stay marked
for review and render without an emblem until their mapping is verified.
Mapped emblems appear in league tables, Recent Games tables, matchday results,
and scoreline popups. Older saved tables use unambiguous club and league names
to find emblems; unknown or ambiguous clubs remain without one. Standings and
matchday results update after the player's match popup,
with teams moving to their new positions. Round-robin fixtures balance home and
away matches throughout the season. Women's teams that share a club crest can reuse the existing men's
emblem file rather than duplicating the image.
The login screen's **League Teams** link opens a browsable directory of every
league and its clubs, including clubs without imported players. Each row shows
the database Club ID, any mapped emblem, and the logo TeamID when available.
Use the Club ID when reporting a missing or incorrect emblem; include the
league and season if you send a batch of corrections.

#### Adding or correcting emblems

Emblem PNGs are sourced locally from the FMG Standard Logos 2024.04 pack; they
are not downloaded from the internet:

```text
C:\Users\andre\Documents\Sports Interactive\Football Manager 2024\graphics\FMG Standard Logos 2024.04\Clubs\Normal\Normal
```

The source files are named `<FM UID>.png`. For each change, verify the database
Club ID, FM UID, and matched club name from a trusted mapping first. Only use
rows marked verified; leave uncertain mappings for review. Check that the exact
`<FM UID>.png` exists in the source folder, then copy only that file into
`public/club-emblems/` without renaming it. For example, in PowerShell:

```powershell
$source = 'C:\Users\andre\Documents\Sports Interactive\Football Manager 2024\graphics\FMG Standard Logos 2024.04\Clubs\Normal\Normal'
$uid = '<FM UID>'
Copy-Item -LiteralPath (Join-Path $source "$uid.png") -Destination "public\club-emblems\$uid.png"
```

Update `club-emblem-map.json` by database Club ID with the UID as `teamId`,
the verified FM club name as `sourceName`, and `/club-emblems/<FM UID>.png` as
`emblemPath`; set `status` to `matched` and record the applicable
`matchMethod`. Separate database clubs may share a UID and emblem only when
their shared identity or crest is verified. Update the corresponding
`team-logo-inventory.csv` row when present, including its source and
`matched-local` status. If the mapping is unverified or its PNG is unavailable,
keep it `needs-review` with no emblem path.

After mapping, refresh the map summary counts and
`missing-team-logos-current.txt`. That list is grouped by league and contains
all entries still marked `needs-review`. Verify each mapped path points to an
existing PNG, then run `npm run build`.

### Importing player data

The Kaggle CSV importer reads a local file; it does not download or redistribute
the dataset. Confirm that your intended use is allowed by the dataset and
underlying data terms before importing it.

For historical FIFA editions, first import the edition-specific league
assignments from an `.xlsx` workbook:

```sh
npx tsx scripts/import-league-mapping.js "C:\path\to\fifa-league-mapping.xlsx" --dry-run
npm run db:import:leagues -- "C:\path\to\fifa-league-mapping.xlsx"
```

Use the first worksheet with one row per club and these columns: `season`,
`league`, and `club`. `edition` or `year` can be used instead of `season`;
`league_name` instead of `league`; and `club_name`, `team`, or `team_name`
instead of `club`. Use edition labels consistently (for example, `FIFA 15`
through `FIFA 20`) so they match the player import's `season` values. Rows for
the same club in the same edition must be unique. The importer validates the
whole workbook before writing, updates existing assignments for the same
edition/club, and does not delete unrelated records.

After obtaining an authorized CSV, run:

```sh
npm run db:import:players -- "C:\path\to\ea-fc27-players.csv"
```

The importer accepts normalized columns (`player_id`, `overall_rating`,
`position`, and `club`) or FIFA/SoFIFA columns (`sofifa_id`, `overall`,
`player_positions`, and `club`). Names can come from `common_name`, `name`,
`short_name`, or `long_name`; ratings and nationality are imported when present.
Re-imports update matching players by ID and season and do not delete records
absent from the CSV. An optional `season` or `year` column versions the records;
rows without either default to `2026/2027`. Use `--season` to set the season for
the whole file. A `league` column can assign leagues directly. If it is omitted,
the importer resolves club names against the season-specific league workbook.
Unmapped or ambiguous clubs stop the import unless `--allow-unmapped` is
provided; that option leaves those players attached to clubs without a league.

For example, to import a FIFA roster into `2020/2021` while leaving players
outside the imported league tables unassigned:

```sh
npx tsx scripts/import-kaggle-csv.js "C:\path\to\players_20.csv" --season "2020/2021" --allow-unmapped
```

### Party rooms

The local API provides open rooms and password-protected private rooms for up
to eight managers. League selection can be controlled by the host, voted on by
every member (the host can start after everyone has voted), or randomized from
available leagues. Draft rules, formation, and player picks are shared through
the API. A host can start a room alone; vote mode still requires every current
member to submit a league choice. The API selects and shares the formation
before the host confirms the draft, so every member sees the same carousel
result. When the draft finishes, the room shares a simulation seed so every
member sees the same fixtures, scores, and standings. After an application
update, all members should reload before simulating so they use the same
simulation version. Random-club drafts
progress independently per manager, while shared-club drafts use an enforced
sequential pick order. New solo drafts use random clubs; the shared-club rule
remains available in party rooms. A club can be offered at most twice per
manager, or twice in total when the club is shared. Older saved drafts use
their recorded picks to recover club history where possible. While picking, the
shared pick feed appears below the pitch on desktop and below the player list
on mobile, showing each picker's name, player flag, positions, and rating.
Reloading the page in the same tab reconnects to its current room automatically.
Short synthesized tones announce lobby arrivals and the start of your picking turn.
Leaving from the draft disbands the room and returns all managers to the start screen.
Completed party games are saved in SQLite and listed under Party Rooms; the
latest 20 entries open to a final table and each manager's XI. New games also
show each manager's picks in order with their draft clubs and available emblems.
Older games show players by formation position because pick order and clubs
were not recorded.

### Match simulation

Domestic and Champions League matches use the same score model. It averages
effective starting-XI ratings by assigned formation position, counting an empty
slot as 60. Attack is 70% attackers and 30% midfield; defence is 70% defenders
and 30% goalkeeper. Attacking strength, opposing defence, midfield advantage
and home advantage determine each team's expected goals, with attack and defence
rating differences weighted at 0.036 per point. Actual scores are
sampled from Poisson distributions, so draws and upsets remain possible.
Stronger lineups have a larger expected-goals advantage but are not guaranteed
to win or advance; level knockout aggregates use a random penalty winner.
When a position group is absent, the overall team rating is used for that
group. The overall rating still determines Champions League pots.

### Champions League

Select **Champions League** in solo mode or from a party room's league picker.
Managers choose a draft pool before drafting: all 73 clubs, without first-round
entrants, without first- and second-round entrants, or only the 31 direct
league-phase entrants. There are no direct third-round entrants, so excluding
them does not change the pool. The party host sets the pool in the lobby,
including for voted or random leagues; it applies only to Champions League.
Winning the competition unlocks the achievement for the selected draft pool,
in either solo or party. Each pool's achievement is earned separately.
These choices affect the draft pool, not the qualifying draw. Each manager
then takes over a random first-round club, displayed as their username and
country flag. Party managers share the draw and results; each can continue
watching or leave after elimination. Signed-in solo draft progress can be
resumed as with a domestic league; competition playback starts again after a
party reconnect. Matches and results advance automatically at intervals,
pausing after elimination so the manager can choose whether to continue.

The approved 2026/27-inspired Champions Path has 28 first-round teams, 10
second-round entrants and four play-off entrants. Five winners join 31 direct
league-phase clubs, including Fenerbahçe and Olympiacos in place of the two
League Path winners. Bodø/Glimt replaces Breiðablik in the first round: the
database's Breiðablik roster belongs to its women's team. Other substitutes
and multiple clubs per association are game approximations, not official UEFA
qualification.

The 36-team league phase uses four rating-based pots, with one home and one
away opponent from each pot. The draw attempts to avoid same-association
opponents and more than two opponents from one association; the screen reports
if those restrictions had to be relaxed. The top eight enter the round of 16,
9–24 enter the seeded knockout play-offs, and the rest are eliminated.
Qualifying and knockout ties use two legs; the final is one match, with
penalties deciding level ties. League-phase ranking uses points, goal
difference, goals, away goals, wins, away wins and opponents' records, then
team rating and ID where official disciplinary and coefficient data are not
available. Knockout pairings and tie-breakers are game approximations.
Each manager's matches use the same animated score and goal-scorer popup as
domestic drafts. Scorers are generated for playback without changing the
shared simulation results. Second-leg rows show both the match and aggregate
score and highlight the tie winner; qualifying and knockout results involving
any manager are also highlighted. A tied aggregate is decided on penalties.
At the end, switch between the final competition ranking, all match scores by
round and each manager's formation. The final competition ranking orders teams
by elimination stage, not league-phase points; its match totals cover the whole
competition.

Completed solo and party games, including guest games, are saved publicly and
can be opened from Recent Games above the competition selector. Switch between
Solo and Party to see the latest five in each mode. Party cards show team
ratings; cards show league placements or Champions League stages as applicable.
Solo cards are clickable and show league and manager flags without repeating
the formation or team rating. Recent Champions League games
have Qualifier, League, Knockout and Formation XI tabs. Match tabs show only
manager matches; party games include every manager, without duplicating
matches between managers. The League tab shows the saved 36-team league-phase
table and each qualified manager's eight league-phase games. Older games do not
contain match scores or the league-phase table and show an unavailable message.
Older party games may not have a saved stage or draft-pick
history. New solo drafts preserve pick order and
clubs across saved-progress resumes; older resumed drafts without this history
show players by formation position instead. Saving a Champions League result
after elimination records the already-simulated outcome of the competition.
Run the database migrations and regenerate the Prisma client after updating.

Users can register or sign in with a username and password. Account passwords
are stored as salted scrypt hashes, and sign-in sessions use HttpOnly cookies.
Signed-in users can resume or discard their latest solo draft; progress is saved
after each round. Party-room progress is not persisted to accounts.
The top bar tracks consecutive UTC days on which a draft is started and counts
unlocked milestones. Each league season has its own win achievement; match
milestones include a hat-trick and four or five goals by one player, five to
seven team goals, and five- and ten-match win streaks within one season.
Comeback achievements require winning 3–2 after trailing 0–2 or winning 4–3
after trailing 0–3 in the same match. These match milestones also apply to
Champions League matches. Two further achievements require losing 2–3 after
leading 2–0 or losing 3–4 after leading 3–0 in the same match. There are also unbeaten-season, completed-party-game,
five-solo-draft and five-party-draft achievements. Draft milestones count
completed 11-player drafts separately by mode and do not retroactively count
games completed before tracking was added. Guest stats are stored locally in
the browser; account stats sync through the API. Newly unlocked achievements
appear briefly at the top of the screen, one at a time.
Select your name in the top bar to see completed solo and party drafts, solo
and party league wins, party highest placements, and the party partners played
with most often. Highest placement means the first manager in the final table
when at least two managers played; a league winner can also earn it. Partner
counts use display names and include guests. When the profile migration runs,
existing party games are matched once to existing account IDs by case-insensitive
manager name; duplicate-name games are excluded. These matches are estimates:
guests can use account names. Older party-draft results and partners are omitted
in favor of these saved games to avoid double counting, so some older activity
may be missing. Draft totals are not backfilled. Guest stats remain local and
do not include historical saved games. Older guest draft counts that reached
the previous five-draft limit are shown as minimums.
Selecting any statistic except Most played with opens a top-10 leaderboard of
registered accounts; guests can view it but their local statistics are not
ranked. Ties are ordered by username. Countries are saved when an account
continues from the country selector. Existing accounts use their most recent
name-matched saved party country when available, otherwise an unknown flag;
historical matches are not verified account identity.
The achievement dialog can filter milestones by account, player, team, or
league; unlocked milestones appear first with a lighter background.

Party-room state is held in API-process memory: restarting the API closes all
rooms, and rooms with no activity expire after eight hours. Private-room
passwords are stored as salted scrypt hashes.

## Production

Build the static site into `dist/`, then preview it locally:

```sh
npm run build
npm run preview
```

The static production build does not include the local Prisma API. A deployed
app needs a server that can access the database and provide the same `/api`
routes.
