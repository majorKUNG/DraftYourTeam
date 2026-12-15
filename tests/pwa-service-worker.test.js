import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/service-worker.js", import.meta.url), "utf8");

function createWorker({ fetch, cache, keys = [], showNotification, openWindow }) {
  const handlers = {};
  const deleted = [];
  const self = {
    location: { origin: "https://majorazo.se" },
    clients: { claim: async () => {}, openWindow },
    registration: { showNotification },
    skipWaiting: async () => {},
    addEventListener(type, handler) { handlers[type] = handler; }
  };
  vm.runInNewContext(source, {
    self, fetch, Request, Response, URL, Promise,
    caches: {
      open: async () => cache,
      keys: async () => keys,
      delete: async key => { deleted.push(key); }
    }
  });
  return { handlers, deleted };
}

test("push displays an invitation and its click opens the login-aware link", async () => {
    let notification, opened, closed = false, pending;
    const worker = createWorker({
      fetch: async () => {}, cache: {},
      showNotification: async (title, options) => { notification = { title, options }; },
      openWindow: async target => { opened = target; },
    });
    const id = "1ed545b5-75a1-4ad0-9aae-00424bc4af11";
    worker.handlers.push({
      data: { json: () => ({ invitationId: id, hostName: "Host" }) },
      waitUntil(promise) { pending = promise; },
    });
    await pending;
    assert.equal(notification.title, "Party invitation");
    assert.match(notification.options.body, /Host invited/);
    worker.handlers.notificationclick({
      notification: { data: notification.options.data, close() { closed = true; } },
      waitUntil(promise) { pending = promise; },
    });
    await pending;
    assert.equal(closed, true);
    assert.equal(opened, `/?invite=${id}`);
});

test("notification clicks cannot navigate to an external URL", async () => {
    let opened, pending;
    const worker = createWorker({ fetch: async () => {}, cache: {}, openWindow: async target => { opened = target; } });
    worker.handlers.notificationclick({
      notification: { data: { invitationId: "https://example.com" }, close() {} },
      waitUntil(promise) { pending = promise; },
    });
    await pending;
    assert.equal(opened, "/");
});

test("navigations use the network and show the offline page only on network failure", async () => {
  const offline = new Response("Offline");
  let online = true;
  const worker = createWorker({
    fetch: async () => {
      if (!online) throw new TypeError("Network unavailable");
      return new Response("Live");
    },
    cache: { match: async () => offline }
  });
  const request = { method: "GET", mode: "navigate", url: "https://majorazo.se/" };
  let result;
  const event = { request, respondWith(promise) { result = promise; } };
  worker.handlers.fetch(event);
  assert.equal(await (await result).text(), "Live");
  online = false;
  worker.handlers.fetch(event);
  assert.equal(await (await result).text(), "Offline");
});

test("API, asset, and cross-origin requests bypass the service worker", () => {
  const worker = createWorker({ fetch: () => { throw new Error("Unexpected fetch"); }, cache: {} });
  const requests = [
    { method: "GET", mode: "navigate", url: "https://majorazo.se/api" },
    { method: "GET", mode: "navigate", url: "https://majorazo.se/api/leagues" },
    { method: "POST", mode: "cors", url: "https://majorazo.se/api/auth/login" },
    { method: "GET", mode: "cors", url: "https://majorazo.se/style.css" },
    { method: "GET", mode: "navigate", url: "https://example.com/" }
  ];
  for (const request of requests) {
    let intercepted = false;
    worker.handlers.fetch({ request, respondWith() { intercepted = true; } });
    assert.equal(intercepted, false);
  }
});

test("activation removes only old Majorazo offline caches", async () => {
  const worker = createWorker({
    fetch: async () => {},
    cache: {},
    keys: ["majorazo-offline-v0", "majorazo-offline-v1", "another-app"]
  });
  let activation;
  worker.handlers.activate({ waitUntil(promise) { activation = promise; } });
  await activation;
  assert.deepEqual(worker.deleted, ["majorazo-offline-v0"]);
});
