const { test, expect } = require("@playwright/test");

async function ready(page) {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

test("PWA manifest, icons and service worker satisfy Chromium installability", async ({
  page,
}) => {
  await ready(page);
  const manifestResponse = await page.request.get("/manifest.webmanifest");
  expect(manifestResponse.headers()["content-type"]).toContain(
    "application/manifest+json",
  );
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    lang: "pt-BR",
  });
  for (const icon of manifest.icons) {
    const size = Number(icon.sizes.split("x")[0]);
    const dimensions = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, icon.src);
    expect(dimensions).toEqual([size, size]);
  }
  const session = await page.context().newCDPSession(page);
  await session.send("Page.enable");
  const appManifest = await session.send("Page.getAppManifest");
  expect(appManifest.errors).toEqual([]);
  const installability = await session.send("Page.getInstallabilityErrors");
  expect(installability.installabilityErrors).toEqual([]);
});

test("PWA shows a connection screen offline without caching study data", async ({
  page,
  context,
}) => {
  await ready(page);
  await expect(page.locator("#phrase-count")).not.toHaveText("—");
  const cachedPaths = await page.evaluate(async () => {
    const result = [];
    for (const key of await caches.keys()) {
      if (!key.startsWith("mnemo-pwa-")) continue;
      for (const request of await (await caches.open(key)).keys()) {
        result.push(new URL(request.url).pathname);
      }
    }
    return result.sort();
  });
  expect(cachedPaths).toEqual([
    "/assets/app.css",
    "/favicon.svg",
    "/offline.html",
  ]);
  await context.setOffline(true);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Não foi possível conectar" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Tentar novamente" }),
  ).toBeVisible();
  const apiUnavailable = await page.evaluate(async () => {
    try {
      await fetch("/web-api/learners/pessoal/dashboard", {
        headers: { "X-Mnemo-Client": "web" },
      });
      return false;
    } catch {
      return true;
    }
  });
  expect(apiUnavailable).toBe(true);
  await context.setOffline(false);
  await page.getByRole("link", { name: "Tentar novamente" }).click();
  await expect(page.locator("#phrase-count")).not.toHaveText("—");
});
