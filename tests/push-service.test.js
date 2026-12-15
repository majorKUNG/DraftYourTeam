import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import test from "node:test";
import webPush from "web-push";
import { createPushService } from "../push-service.js";

function fixture() {
  const rows = [];
  const prisma = {
    pushSubscription: {
      async upsert({ where, create, update }) {
        const row = rows.find(item => item.endpoint === where.endpoint);
        if (row) Object.assign(row, update);
        else rows.push({ id: String(rows.length + 1), ...create });
      },
      async findMany({ where }) { return rows.filter(item => item.userId === where.userId); },
      async deleteMany({ where }) {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (Object.entries(where).every(([key, value]) => rows[i][key] === value)) rows.splice(i, 1);
        }
        return { count: before - rows.length };
      },
    },
  };
  const keys = webPush.generateVAPIDKeys();
  const service = createPushService(prisma, {
    VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:test@example.com",
  });
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/example",
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
  };
  return { rows, service, subscription };
}

test("subscriptions reject arbitrary destinations and belong to one account", async () => {
  const { rows, service, subscription } = fixture();
  await assert.rejects(service.subscribe("user", { ...subscription, endpoint: "https://example.com/" }), { status: 400 });
  await assert.rejects(service.subscribe("user", { ...subscription, endpoint: "https://fcm.googleapis.com:444/" }), { status: 400 });
  await service.subscribe("first", subscription);
  assert.equal(await service.unsubscribe("other", subscription.endpoint), false);
  await service.subscribe("second", subscription);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, "second");
  assert.equal(await service.unsubscribe("second", subscription.endpoint), true);
});

test("expired push endpoints are removed and failed delivery is reported", async () => {
  const { rows, service, subscription } = fixture();
  await service.subscribe("user", subscription);
  const original = webPush.sendNotification;
  webPush.sendNotification = async () => { const error = new Error("Gone"); error.statusCode = 410; throw error; };
  try {
    const result = await service.sendInvitation("user", { id: "invite", hostName: "Host" });
    assert.deepEqual(result, { delivered: 0, failed: 1 });
    assert.equal(rows.length, 0);
  } finally {
    webPush.sendNotification = original;
  }
});

test("push payload identifies the invitation without exposing room credentials", async () => {
  const { service, subscription } = fixture();
  await service.subscribe("user", subscription);
  const original = webPush.sendNotification;
  let payload;
  webPush.sendNotification = async (_subscription, body) => { payload = JSON.parse(body); };
  try {
    const result = await service.sendInvitation("user", { id: "invite", hostName: "Host", password: "secret" });
    assert.deepEqual(result, { delivered: 1, failed: 0 });
    assert.deepEqual(payload, { invitationId: "invite", hostName: "Host" });
  } finally {
    webPush.sendNotification = original;
  }
});
