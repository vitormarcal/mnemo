const { test, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");

function wav(seconds = 2) {
  const size = Math.floor(8000 * seconds) * 2;
  const bytes = Buffer.alloc(44 + size);
  bytes.write("RIFF");
  bytes.writeUInt32LE(36 + size, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(size, 40);
  return bytes;
}
async function setup(page, seconds = 2) {
  const profile = randomUUID();
  await page.addInitScript((profile) => {
    if (!localStorage.getItem("mnemo.learner"))
      localStorage.setItem("mnemo.learner", profile);
  }, profile);
  const base = `/web-api/learners/${profile}`;
  const headers = { "X-Mnemo-Client": "web" };
  const deck = await (
    await page.request.post(`${base}/decks`, {
      headers,
      data: { name: "Listening" },
    })
  ).json();
  for (const [question, deck_id] of [
    ["First audio", ""],
    ["Second audio", deck.id],
  ]) {
    const response = await page.request.post(`${base}/phrases/upload`, {
      headers,
      multipart: {
        question,
        answer: "Tradução",
        ...(deck_id ? { deck_id } : {}),
        audio: {
          name: "test.wav",
          mimeType: "audio/wav",
          buffer: wav(seconds),
        },
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  await page.request.post(`${base}/phrases`, {
    headers,
    data: { question: "Without audio", answer: "Texto" },
  });
  await page.goto("/playlist");
  await expect(page.locator("#playlist-total")).toHaveText("2");
  return { profile, base, headers, deck };
}

test("playlist plays continuously, saves completed listens and leaves Anki reviews unchanged", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { base } = await setup(page, 0.8);
  await expect(page.locator(".playlist-track")).toHaveCount(2);
  await expect(page.locator("#playlist-duration")).toHaveText("2 s");
  await page.locator(".playlist-track-play").first().click();
  await expect
    .poll(async () =>
      (
        await (
          await page.request.get(`${base}/playlist`, {
            headers: { "X-Mnemo-Client": "web" },
          })
        ).json()
      ).items.reduce((n, t) => n + t.plays, 0),
    )
    .toBe(2);
  const stats = await (
    await page.request.get(`${base}/statistics?days=30`, {
      headers: { "X-Mnemo-Client": "web" },
    })
  ).json();
  expect(stats.graphs.today.answer_count).toBe(0);
  const data = await (
    await page.request.get(`${base}/playlist`, {
      headers: { "X-Mnemo-Client": "web" },
    })
  ).json();
  expect(data.listened).toBeGreaterThan(1.2);
  await page.reload();
  await expect(page.locator(".playlist-track-progress").first()).toContainText(
    "1/10 escutas",
  );
  expect(errors).toEqual([]);
});

test("playlist order and exclusions persist, restore preserves cards, and filters work on mobile", async ({
  page,
}) => {
  const { base, deck } = await setup(page);
  await page
    .getByRole("button", { name: "Mover para cima: First audio", exact: true })
    .click();
  await expect(page.locator(".playlist-track-info strong").first()).toHaveText(
    "First audio",
  );
  await page.reload();
  await expect(page.locator(".playlist-track-info strong").first()).toHaveText(
    "First audio",
  );
  await page
    .getByRole("button", {
      name: "Remover da playlist: First audio",
      exact: true,
    })
    .click();
  await expect(page.locator("#playlist-total")).toHaveText("1");
  const phrases = await (
    await page.request.get(`${base}/phrases`, {
      headers: { "X-Mnemo-Client": "web" },
    })
  ).json();
  expect(phrases.items.length).toBe(3);
  await page.locator("#playlist-restore").click();
  await expect(page.locator("#playlist-total")).toHaveText("2");
  await page.locator("#deck-select").selectOption(deck.id);
  await expect(page.locator(".playlist-track")).toHaveCount(1);
  await expect(page.locator(".playlist-track-info strong")).toHaveText(
    "Second audio",
  );
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: "/tmp/mnemo-playlist-mobile.png",
    fullPage: true,
  });
});

test("playlist resumes position, does not credit seeking, and stops on profile change", async ({
  page,
}) => {
  const { base } = await setup(page, 8);
  await page.locator(".playlist-track-play").first().click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.5);
  await page.getByRole("button", { name: "Pausar", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get(`${base}/playlist`, {
              headers: { "X-Mnemo-Client": "web" },
            })
          ).json()
        ).items[0].position,
    )
    .toBeGreaterThan(0.5);
  await page.reload();
  await expect(page.locator("#playlist-total")).toHaveText("2");
  await page.getByRole("button", { name: "Reproduzir", exact: true }).click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.5);
  await page.locator("#playlist-audio").evaluate((a) => {
    a.currentTime = a.duration - 0.1;
  });
  await expect
    .poll(() => page.locator("#playlist-title").textContent())
    .toBe("First audio");
  const data = await (
    await page.request.get(`${base}/playlist`, {
      headers: { "X-Mnemo-Client": "web" },
    })
  ).json();
  expect(data.items[0].plays).toBe(0);
  expect(data.listened).toBeLessThan(4);
  await page.locator("#profile-button").click();
  await page.locator("#learner-input").fill(randomUUID());
  await page.locator("#profile-form").evaluate((form) => form.requestSubmit());
  await expect(page.locator("#playlist-total")).toHaveText("0");
  expect(
    await page
      .locator("#playlist-audio")
      .evaluate((a) => a.paused && !a.getAttribute("src")),
  ).toBe(true);
  await expect(page.locator("#playlist-empty")).toBeVisible();
});

test("lost listening response retries the same event without duplicating progress", async ({
  page,
}) => {
  const { base } = await setup(page, 0.8);
  let lost = false;
  await page.route("**/playlist/*/progress", async (route) => {
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort();
    } else await route.continue();
  });
  await page.locator("#playlist-repeat").selectOption("one");
  await page.locator(".playlist-track-play").first().click();
  await expect.poll(() => lost).toBe(true);
  await page.getByRole("button", { name: "Pausar", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(localStorage).filter((key) =>
            key.startsWith("mnemo.playlist.event."),
          ).length,
      ),
    )
    .toBe(0);
  const data = await (
    await page.request.get(`${base}/playlist`, {
      headers: { "X-Mnemo-Client": "web" },
    })
  ).json();
  expect(data.items[0].plays).toBe(1);
  await page.screenshot({ path: "/tmp/mnemo-playlist.png", fullPage: true });
});
