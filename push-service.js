import webPush from "web-push";
import { PartyRoomError } from "./party-room-service.js";

const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "push.services.mozilla.com", "notify.windows.com"];

function validateSubscription(value) {
  const endpoint = value?.endpoint;
  let url;
  try { url = new URL(endpoint); } catch { throw new PartyRoomError(400, "Invalid push subscription."); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      !(PUSH_HOSTS.includes(host) || host === "push.apple.com" || host.endsWith(".push.apple.com")) ||
      endpoint.length > 2048) throw new PartyRoomError(400, "Unsupported push subscription endpoint.");
  const p256dh = value?.keys?.p256dh, auth = value?.keys?.auth;
  if (typeof p256dh !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(p256dh) ||
      Buffer.from(p256dh, "base64url").length !== 65 || Buffer.from(p256dh, "base64url")[0] !== 4 ||
      typeof auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(auth) ||
      Buffer.from(auth, "base64url").length !== 16) {
    throw new PartyRoomError(400, "Invalid push subscription keys.");
  }
  return { endpoint, p256dh, auth };
}

export function createPushService(prisma, config = process.env) {
  const publicKey = config.VAPID_PUBLIC_KEY, privateKey = config.VAPID_PRIVATE_KEY, subject = config.VAPID_SUBJECT;
  const configured = Boolean(publicKey && privateKey && subject);
  if (configured) webPush.setVapidDetails(subject, publicKey, privateKey);
  function getPublicKey() {
    if (!configured) throw new PartyRoomError(503, "Invite notifications are not configured on the server.");
    return publicKey;
  }
  async function subscribe(userId, value) {
    getPublicKey();
    const subscription = validateSubscription(value);
    await prisma.pushSubscription.upsert({
      where: { endpoint: subscription.endpoint },
      create: { ...subscription, userId },
      update: { ...subscription, userId },
    });
  }
  async function unsubscribe(userId, endpoint) {
    if (typeof endpoint !== "string" || endpoint.length > 2048) throw new PartyRoomError(400, "Invalid push subscription.");
    const result = await prisma.pushSubscription.deleteMany({ where: { endpoint, userId } });
    return result.count > 0;
  }
  async function sendInvitation(userId, invitation) {
    if (!configured) return { delivered: 0, failed: 0 };
    const subscriptions = await prisma.pushSubscription.findMany({ where: { userId } });
    const outcomes = await Promise.all(subscriptions.map(async subscription => {
      try {
        await webPush.sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          JSON.stringify({ invitationId: invitation.id, hostName: invitation.hostName }),
          { TTL: 8 * 60 * 60, timeout: 5000 },
        );
        return true;
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await prisma.pushSubscription.deleteMany({ where: { id: subscription.id } });
        } else {
          console.error("Could not deliver a party invitation notification:", error.statusCode || error.code || "push service error");
        }
        return false;
      }
    }));
    return { delivered: outcomes.filter(Boolean).length, failed: outcomes.filter(value => !value).length };
  }
  return { getPublicKey, subscribe, unsubscribe, sendInvitation };
}
