const CACHE_NAME = "majorazo-offline-v1";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith("majorazo-offline-") && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let data;
    try { data = event.data?.json() || {}; }
    catch (error) { console.error("Invalid invitation notification:", error); data = {}; }
    const invitationId = typeof data.invitationId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.invitationId)
      ? data.invitationId : null;
    const hostName = typeof data.hostName === "string" ? data.hostName.slice(0, 24) : "";
    await self.registration.showNotification("Party invitation", {
      body: hostName ? `${hostName} invited you to a party.` : "You have a party invitation.",
      icon: "/assets/pwa-192.png",
      data: { invitationId }
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const id = event.notification.data?.invitationId;
  const target = typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
    ? `/?invite=${encodeURIComponent(id)}` : "/";
  event.waitUntil(self.clients.openWindow(target));
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || request.mode !== "navigate" ||
      url.origin !== self.location.origin || url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(OFFLINE_URL) || new Response("Majorazo is offline. Check your connection and try again.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }));
});
