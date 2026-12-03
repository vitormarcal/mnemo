"use strict";

const CACHE = "mnemo-pwa-v4";
const OFFLINE = "/offline.html";
const ASSETS = [OFFLINE, "/assets/app.css", "/favicon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("mnemo-pwa-") && key !== CACHE) {
          await caches.delete(key);
        }
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const navigation =
    request.mode === "navigate" &&
    ["/", "/frases", "/estatisticas", "/playlist"].includes(url.pathname);
  const staticAsset = ASSETS.includes(url.pathname);
  // API calls, audio and review mutations always go directly to the server.
  // Never cache study data or replay a review after reconnecting.
  if (!navigation && !staticAsset) return;
  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (!navigation || response.status < 500) return response;
      } catch {
        // Only the static connection-error page is available offline.
      }
      const cache = await caches.open(CACHE);
      return (
        (await cache.match(navigation ? OFFLINE : url.pathname)) ||
        Response.error()
      );
    })(),
  );
});
