import "dotenv/config";
import { createServer } from "node:http";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "./generated/prisma/client.ts";
import { AuthError, createAuthService } from "./auth-service.js";
import {
  createPartyRoomService,
  PartyRoomError,
} from "./party-room-service.js";
import { createPartyGameService, createSoloGameService, PartyGameError } from "./party-game-service.js";
import { MAX_PARTY_GAME_SNAPSHOT_BYTES } from "./party-limits.js";
import { getChampionsLeague, CHAMPIONS_LEAGUE_ID } from "./champions-league-data.js";
import { createPushService } from "./push-service.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is not set. Check the project .env file.");
}

const port = Number(process.env.API_PORT || 5175);
const adapter = new PrismaBetterSqlite3({ url: databaseUrl });
const prisma = new PrismaClient({ adapter });
const auth = createAuthService(prisma);
const partyRooms = createPartyRoomService(prisma, { competition: () => getChampionsLeague(prisma) });
const partyGames = createPartyGameService(prisma);
const soloGames = createSoloGameService(prisma);
const push = createPushService(prisma);
const AUTH_COOKIE = "draft_session";
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function authTokenFromRequest(request) {
  const cookies = String(request.headers.cookie || "").split(";");
  const cookie = cookies.map((part) => part.trim()).find((part) => part.startsWith(`${AUTH_COOKIE}=`));
  return cookie ? cookie.slice(AUTH_COOKIE.length + 1) : null;
}

function authCookie(token, maxAge = SESSION_MAX_AGE_SECONDS) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${AUTH_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

function requireInviteHost(code, token) {
  const room = partyRooms.get(code, token);
  if (!room.members.find(member => member.id === room.memberId)?.isHost) {
    throw new PartyRoomError(403, "Only the host can do that.");
  }
  if (room.stage !== "lobby") throw new PartyRoomError(409, "Invitations are only available in the lobby.");
}

async function readJson(request, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new PartyRoomError(413, "Request body is too large.");
    }
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PartyRoomError(400, "Request body must be valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PartyRoomError(400, "Request body must be a JSON object.");
  }
  return body;
}

async function handleRequest(request, response) {
  if (!["GET", "POST", "DELETE"].includes(request.method)) {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  const url = new URL(request.url || "/", "http://localhost");
  const segments = url.pathname.split("/").filter(Boolean);
  const authToken = authTokenFromRequest(request);

  if (url.pathname === "/api/auth/register" && request.method === "POST") {
    const body = await readJson(request);
    const session = await auth.register(body.username, body.password);
    sendJson(
      response,
      201,
      { user: session.user },
      { "Set-Cookie": authCookie(session.token) },
    );
    return;
  }

  if (url.pathname === "/api/auth/login" && request.method === "POST") {
    const body = await readJson(request);
    const session = await auth.login(body.username, body.password);
    sendJson(
      response,
      200,
      { user: session.user },
      { "Set-Cookie": authCookie(session.token) },
    );
    return;
  }

  if (url.pathname === "/api/auth/session" && request.method === "GET") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "You are not signed in." });
      return;
    }
    sendJson(response, 200, { user });
    return;
  }

  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    await auth.logout(authToken);
    sendJson(
      response,
      200,
      { loggedOut: true },
      { "Set-Cookie": authCookie("", 0) },
    );
    return;
  }

  if (url.pathname === "/api/profile" && request.method === "GET") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to view your profile." });
      return;
    }
    sendJson(response, 200, await auth.getProfile(user.id));
    return;
  }

  if (url.pathname === "/api/leaderboard" && request.method === "GET") {
    sendJson(response, 200, await auth.getLeaderboard(url.searchParams.get("metric")));
    return;
  }

  if (url.pathname === "/api/profile/country" && request.method === "POST") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to save your country." });
      return;
    }
    const body = await readJson(request);
    sendJson(response, 200, await auth.setCountry(user.id, body.country));
    return;
  }

  if (url.pathname === "/api/activity/play" && request.method === "POST") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to track play activity." });
      return;
    }
    sendJson(response, 200, await auth.recordPlay(user.id));
    return;
  }

  if (url.pathname === "/api/activity/drafts" && request.method === "POST") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to track completed drafts." });
      return;
    }
    const body = await readJson(request);
    sendJson(response, 200, await auth.recordCompletedDraft(user.id, body.draftId, body.mode, body.companions));
    return;
  }

  if (url.pathname === "/api/activity/results" && request.method === "POST") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to track season results." });
      return;
    }
    const body = await readJson(request);
    sendJson(response, 200, await auth.recordSeasonResult(user.id, body.draftId, body.matchWins, body.leagueWon, body.partyHighest));
    return;
  }

  if (url.pathname === "/api/achievements" && request.method === "POST") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to save achievements." });
      return;
    }
    const body = await readJson(request);
    sendJson(response, 200, await auth.unlockAchievement(user.id, body.code));
    return;
  }

  if (url.pathname === "/api/progress") {
    const user = await auth.authenticate(authToken);
    if (!user) {
      sendJson(response, 401, { error: "Sign in to save draft progress." });
      return;
    }
    if (request.method === "GET") {
      sendJson(response, 200, { snapshot: await auth.getDraftProgress(user.id) });
      return;
    }
    if (request.method === "POST") {
      const body = await readJson(request);
      const snapshot = await auth.saveDraftProgress(user.id, body.snapshot);
      sendJson(response, 200, { snapshot });
      return;
    }
    if (request.method === "DELETE") {
      await auth.clearDraftProgress(user.id);
      sendJson(response, 200, { cleared: true });
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (["/api/party-games", "/api/solo-games"].includes(url.pathname) && request.method === "GET") {
    sendJson(response, 200, await (url.pathname === "/api/party-games" ? partyGames : soloGames).list());
    return;
  }

  if (["/api/party-games", "/api/solo-games"].includes(url.pathname) && request.method === "POST") {
    sendJson(response, 201, await (url.pathname === "/api/party-games" ? partyGames : soloGames).record(await readJson(request, MAX_PARTY_GAME_SNAPSHOT_BYTES)));
    return;
  }

  if (
    segments.length === 3 &&
    segments[0] === "api" &&
    ["party-games", "solo-games"].includes(segments[1]) &&
    request.method === "GET"
  ) {
    sendJson(response, 200, await (segments[1] === "party-games" ? partyGames : soloGames).get(decodeURIComponent(segments[2])));
    return;
  }

  if (segments[0] === "api" && (segments[1] === "push" || segments[1] === "invitations")) {
    const user = await auth.authenticate(authToken);
    if (!user) throw new AuthError(401, "Sign in to manage party invitations.");
    if (url.pathname === "/api/push/key" && request.method === "GET") {
      sendJson(response, 200, { publicKey: push.getPublicKey() });
      return;
    }
    if (url.pathname === "/api/push/subscribe" && request.method === "POST") {
      await push.subscribe(user.id, await readJson(request));
      sendJson(response, 200, { subscribed: true });
      return;
    }
    if (url.pathname === "/api/push/unsubscribe" && request.method === "POST") {
      const { endpoint } = await readJson(request);
      sendJson(response, 200, { removed: await push.unsubscribe(user.id, endpoint) });
      return;
    }
    if (url.pathname === "/api/invitations" && request.method === "GET") {
      sendJson(response, 200, partyRooms.listInvitations(user.id));
      return;
    }
    if (segments[1] === "invitations" && segments.length === 4 && segments[3] === "accept" && request.method === "POST") {
      const body = await readJson(request);
      sendJson(response, 200, partyRooms.acceptInvitation(segments[2], {
        ...user, country: typeof body.country === "string" ? body.country : user.country,
      }));
      return;
    }
    sendJson(response, 404, { error: "Invitation action not found." });
    return;
  }

  if (segments[0] === "api" && segments[1] === "rooms") {
    const code = segments[2];
    const token = request.headers["x-room-token"];
    if (segments.length === 3 && code === "leagues" && request.method === "GET") {
      sendJson(response, 200, await partyRooms.leagueOptions());
      return;
    }
    if (segments.length === 2 && request.method === "GET") {
      sendJson(response, 200, partyRooms.list());
      return;
    }
    if (segments.length === 2 && request.method === "POST") {
      sendJson(response, 201, await partyRooms.create(await readJson(request)));
      return;
    }
    if (segments.length === 3 && request.method === "GET") {
      sendJson(response, 200, partyRooms.get(code, token));
      return;
    }
    if (segments.length === 4 && segments[3] === "invite-users" && request.method === "GET") {
      requireInviteHost(code, token);
      sendJson(response, 200, await auth.searchUsernames(url.searchParams.get("q")));
      return;
    }
    if (segments.length === 4 && request.method === "POST") {
      const body = await readJson(request);
      const action = segments[3];
      let result;
      if (action === "invite") {
        requireInviteHost(code, token);
        if (typeof body.username !== "string" || !/^[A-Za-z0-9_-]{3,24}$/.test(body.username.trim())) {
          throw new PartyRoomError(400, "Enter a valid registered username.");
        }
        const recipient = await prisma.user.findUnique({
          where: { usernameNormalized: body.username.trim().toLowerCase() }, select: { id: true },
        });
        if (!recipient) throw new PartyRoomError(404, "User not found.");
        const invitation = partyRooms.invite(code, token, recipient.id);
        let delivery;
        try {
          delivery = await push.sendInvitation(recipient.id, invitation);
        } catch (error) {
          console.error("Could not send party invitation notifications:", error);
          delivery = { delivered: 0, failed: 1 };
        }
        result = { invited: true, ...delivery };
      } else if (action === "join") {
        result = partyRooms.join(code, body);
      } else if (action === "league") {
        result = await partyRooms.setLeague(code, token, body.leagueId);
      } else if (action === "vote") {
        result = await partyRooms.chooseLeague(code, token, body.leagueId);
      } else if (action === "champions-difficulty") {
        result = partyRooms.setChampionsDifficulty(code, token, body.difficulty);
      } else if (action === "start") {
        result = await partyRooms.start(code, token);
      } else if (action === "return-to-lobby") {
        result = partyRooms.returnToLobby(code, token);
      } else if (action === "rule") {
        result = partyRooms.setRule(code, token, body.rule);
      } else if (action === "spin") {
        result = partyRooms.spinFormation(code, token);
      } else if (action === "formation") {
        result = await partyRooms.setFormation(code, token, body.formation);
      } else if (action === "picks") {
        result = await partyRooms.pick(
          code,
          token,
          body.playerId,
          body.slotIndex,
          body.acceptOutOfPosition,
        );
      } else if (action === "leave") {
        result = partyRooms.leave(code, token);
      } else {
        sendJson(response, 404, { error: "Party room action not found." });
        return;
      }
      sendJson(response, 200, result);
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (url.pathname === `/api/competitions/${CHAMPIONS_LEAGUE_ID}` && request.method === "GET") {
    sendJson(response, 200, await getChampionsLeague(prisma));
    return;
  }

  if (url.pathname === "/api/leagues") {
    const leagues = await prisma.league.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        season: true,
        countryCode: true,
        _count: { select: { clubs: true } },
      },
    });
    sendJson(
      response,
      200,
      leagues.map(({ _count, ...league }) => ({
        ...league,
        clubCount: _count.clubs,
      })),
    );
    return;
  }

  if (
    segments.length === 4 &&
    segments[0] === "api" &&
    segments[1] === "leagues" &&
    segments[3] === "clubs"
  ) {
    const leagueId = decodeURIComponent(segments[2]);
    const league = await prisma.league.findUnique({
      where: { id: leagueId },
      select: { id: true },
    });
    if (!league) {
      sendJson(response, 404, { error: "League not found." });
      return;
    }

    const clubs = await prisma.club.findMany({
      where: url.searchParams.get("includeEmpty") === "1"
        ? { leagueId }
        : { leagueId, players: { some: {} } },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        _count: { select: { players: true } },
      },
    });
    sendJson(
      response,
      200,
      clubs.map(({ _count, ...club }) => ({
        ...club,
        playerCount: _count.players,
      })),
    );
    return;
  }

  if (
    segments.length === 4 &&
    segments[0] === "api" &&
    segments[1] === "clubs" &&
    segments[3] === "players"
  ) {
    const clubId = decodeURIComponent(segments[2]);
    const club = await prisma.club.findUnique({
      where: { id: clubId },
      select: { id: true },
    });
    if (!club) {
      sendJson(response, 404, { error: "Club not found." });
      return;
    }

    const players = await prisma.player.findMany({
      where: { clubId, overallRating: { not: null } },
      orderBy: [{ overallRating: "desc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        nationalityCode: true,
        position: true,
        overallRating: true,
      },
    });
    sendJson(response, 200, players);
    return;
  }

  sendJson(response, 404, { error: "API route not found." });
}

const server = createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    if (error instanceof PartyRoomError || error instanceof AuthError || error instanceof PartyGameError) {
      sendJson(response, error.status, { error: error.message });
    } else {
      console.error("API request failed:", error);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "Could not load database data." });
      } else {
        response.destroy(error);
      }
    }
  });
});

server.on("error", (error) => {
  console.error("API server failed:", error);
  process.exitCode = 1;
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Prisma API listening at http://127.0.0.1:${port}`);
});

function shutdown() {
  server.close(() => {
    prisma
      .$disconnect()
      .then(() => process.exit(0))
      .catch((error) => {
        console.error("Failed to disconnect Prisma:", error);
        process.exitCode = 1;
      });
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
