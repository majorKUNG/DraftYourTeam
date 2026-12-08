import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../public/service-worker.js", import.meta.url), "utf8");

function createWorker({ fetch, cache, keys = [] }) {
  const handlers = {};
  const deleted = [];
  const self = {
    location: { origin: "https://majorazo.se" },
    clients: { claim: async () => {} },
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
