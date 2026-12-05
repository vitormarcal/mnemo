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
  const handle = page.getByRole("button", {
    name: "Reordenar: First audio",
    exact: true,
  });
  await handle.scrollIntoViewIfNeeded();
  const target = page.locator(".playlist-track").first();
  const start = await handle.boundingBox(),
    end = await target.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + 2, { steps: 12 });
  await page.mouse.up();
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
  const completionEvents = new Set();
  await page.route("**/playlist/*/progress", async (route) => {
    const event = route.request().postDataJSON();
    if (event.completed) completionEvents.add(event.event_id);
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort();
    } else await route.continue();
  });
  await page
    .getByRole("button", { name: "Repetição: desligada", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Repetição: playlist", exact: true })
    .click();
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
  expect(completionEvents.size).toBeGreaterThan(0);
  expect(data.items[0].plays).toBe(completionEvents.size);
  await page.screenshot({ path: "/tmp/mnemo-playlist.png", fullPage: true });
});

test("keyboard reordering keeps the current audio playing and Escape cancels", async ({
  page,
}) => {
  await setup(page, 8);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.locator(".playlist-track-play").first().click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.2);
  const source = await page.locator("#playlist-audio").evaluate((a) => a.src);
  const handle = page.getByRole("button", {
    name: "Reordenar: Second audio",
    exact: true,
  });
  await handle.focus();
  await handle.press("Space");
  await handle.press("ArrowDown");
  await handle.press("Space");
  await expect(page.locator(".playlist-track-info strong").last()).toHaveText(
    "Second audio",
  );
  await expect(page.locator("#playlist-tracks")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  expect(
    await page.locator("#playlist-audio").evaluate((a) => !a.paused && a.src),
  ).toBe(source);
  await handle.press("Space");
  await handle.press("ArrowUp");
  await handle.press("Escape");
  await expect(page.locator(".playlist-track-info strong").last()).toHaveText(
    "Second audio",
  );
  await expect(handle).toBeFocused();
  expect(errors).toEqual([]);
});

test("touch handle reorders tracks and saves the new order", async ({
  page,
}) => {
  await setup(page);
  await page.setViewportSize({ width: 375, height: 812 });
  const handle = page.getByRole("button", {
    name: "Reordenar: First audio",
    exact: true,
  });
  await handle.scrollIntoViewIfNeeded();
  const start = await handle.boundingBox();
  const target = await page.locator(".playlist-track").first().boundingBox();
  const session = await page.context().newCDPSession(page);
  const from = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  const to = { x: target.x + target.width / 2, y: target.y + 5 };
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [from],
  });
  for (let step = 1; step <= 12; step++)
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: from.x + ((to.x - from.x) * step) / 12,
          y: from.y + ((to.y - from.y) * step) / 12,
        },
      ],
    });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(page.locator(".playlist-track-info strong").first()).toHaveText(
    "First audio",
  );
  await expect(page.locator("#playlist-tracks")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.reload();
  await expect(page.locator(".playlist-track-info strong").first()).toHaveText(
    "First audio",
  );
  await page.screenshot({
    path: "/tmp/mnemo-playlist-drag-mobile.png",
    fullPage: true,
  });
});

async function seedPlays(page, base, count, everyTrack = false) {
  const headers = { "X-Mnemo-Client": "web" };
  const data = await (
    await page.request.get(`${base}/playlist`, { headers })
  ).json();
  for (const track of everyTrack ? data.items : data.items.slice(0, 1)) {
    for (let index = 0; index < count; index++) {
      const response = await page.request.post(
        `${base}/playlist/${track.note_id}/progress`,
        {
          headers,
          data: {
            version: track.version,
            event_id: randomUUID(),
            position: 0,
            listened: 0,
            completed: true,
          },
        },
      );
      expect(response.ok()).toBeTruthy();
    }
  }
  return data.items;
}

test("finishing the goal moves a track to completed and changing the goal reclassifies without losing listens", async ({
  page,
}) => {
  const { base } = await setup(page, 0.8);
  await seedPlays(page, base, 9);
  await page.reload();
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(2);
  await expect(page.locator("#playlist-completed")).toBeHidden();
  await page.locator("#playlist-tracks .playlist-track-play").first().click();
  await expect(
    page.locator("#playlist-completed-tracks .playlist-track"),
  ).toHaveCount(1);
  await expect(page.locator("#playlist-completed-count")).toHaveText("1");
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(1);
  await expect(page.locator("#playlist-completed-tracks")).toContainText(
    "Escutas: 10",
  );
  await page.locator("#playlist-goal").fill("20");
  await page.locator("#playlist-goal").press("Tab");
  await expect(page.locator("#playlist-completed")).toBeHidden();
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(2);
  await expect(page.locator("#playlist-tracks")).toContainText("10/20 escutas");
  await page.reload();
  await expect(page.locator("#playlist-goal")).toHaveValue("20");
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(2);
  await page.locator("#playlist-goal").fill("5");
  await page.locator("#playlist-goal").press("Tab");
  await expect(page.locator("#playlist-completed-tracks")).toContainText(
    "Escutas: 10",
  );
  await page.screenshot({
    path: "/tmp/mnemo-playlist-completed.png",
    fullPage: true,
  });
});

test("completed tracks support ordering and a higher goal keeps playback running", async ({
  page,
}) => {
  const { base } = await setup(page, 8);
  await seedPlays(page, base, 10, true);
  await page.reload();
  await expect(
    page.locator("#playlist-completed-tracks .playlist-track"),
  ).toHaveCount(2);
  await expect(page.locator("#playlist-pending-empty")).toBeVisible();
  const handle = page.getByRole("button", {
    name: "Reordenar: First audio",
    exact: true,
  });
  await handle.focus();
  await handle.press("Space");
  await handle.press("ArrowUp");
  await handle.press("Space");
  await expect(
    page
      .locator("#playlist-completed-tracks .playlist-track-info strong")
      .first(),
  ).toHaveText("First audio");
  await page.reload();
  await expect(
    page
      .locator("#playlist-completed-tracks .playlist-track-info strong")
      .first(),
  ).toHaveText("First audio");
  await page
    .locator("#playlist-completed-tracks .playlist-track-play")
    .first()
    .click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.2);
  const source = await page.locator("#playlist-audio").evaluate((a) => a.src);
  await page.locator("#playlist-goal").fill("20");
  await page.locator("#playlist-goal").press("Tab");
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(2);
  expect(
    await page.locator("#playlist-audio").evaluate((a) => !a.paused && a.src),
  ).toBe(source);
  await expect(page.locator("#playlist-completed")).toBeHidden();
});

test("playlist shows ten at a time and shuffle does not fetch extra tracks, and refresh starts at the first track", async ({
  page,
}) => {
  const { base, headers } = await setup(page, 8);
  const original = await (
    await page.request.get(`${base}/playlist`, { headers })
  ).json();
  for (let index = 0; index < 21; index++) {
    const response = await page.request.post(`${base}/phrases/upload`, {
      headers,
      multipart: {
        question: `Extra audio ${index}`,
        answer: "Tradução",
        audio: { name: "test.wav", mimeType: "audio/wav", buffer: wav(8) },
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  const old = original.items.at(-1);
  await page.request.post(`${base}/playlist/${old.note_id}/progress`, {
    headers,
    data: {
      version: old.version,
      event_id: randomUUID(),
      position: 4,
      listened: 1,
    },
  });
  const queries = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/playlist?"))
      queries.push(request.url());
  });
  await page.reload();
  await expect(page.locator("#playlist-page-count")).toHaveText(
    "Mostrando 10 de 23 áudios",
  );
  await expect(page.locator(".playlist-track")).toHaveCount(10);
  await expect(page.locator("#playlist-title")).toHaveText("Extra audio 20");
  await expect(page.locator("#playlist-current-time")).toHaveText("0:00");
  expect(queries).toHaveLength(1);
  expect(new URL(queries[0]).searchParams.get("limit")).toBe("10");
  await page.locator("#playlist-shuffle").click();
  expect(queries).toHaveLength(1);
  await expect(page.locator(".playlist-track")).toHaveCount(10);
  await page
    .getByRole("button", { name: "Carregar mais 10", exact: true })
    .click();
  await expect(page.locator(".playlist-track")).toHaveCount(20);
  await expect(page.locator("#playlist-page-count")).toHaveText(
    "Mostrando 20 de 23 áudios",
  );
  await page
    .getByRole("button", { name: "Carregar mais 3", exact: true })
    .click();
  await expect(page.locator(".playlist-track")).toHaveCount(23);
  await expect(page.locator("#playlist-more")).toBeHidden();
  await page.reload();
  await expect(page.locator(".playlist-track")).toHaveCount(10);
});

test("refresh resets the player to the top track instead of the last played one", async ({
  page,
}) => {
  await setup(page, 8);
  await page.locator(".playlist-track-play").last().click();
  await expect(page.locator("#playlist-title")).toHaveText("First audio");
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.5);
  await page.getByRole("button", { name: "Pausar", exact: true }).click();
  await page.reload();
  await expect(page.locator("#playlist-title")).toHaveText("Second audio");
  await expect(page.locator("#playlist-current-time")).toHaveText("0:00");
  expect(
    await page
      .locator("#playlist-audio")
      .evaluate((a) => a.paused && !a.getAttribute("src")),
  ).toBe(true);
});

for (const random of [false, true]) {
  test(`player stops after ten explicitly loaded tracks${random ? " in shuffle mode" : ""}`, async ({
    page,
  }) => {
    const { base, headers } = await setup(page, 0.4);
    for (let index = 0; index < 10; index++) {
      const response = await page.request.post(`${base}/phrases/upload`, {
        headers,
        multipart: {
          question: `Queue audio ${index}`,
          answer: "Tradução",
          audio: { name: "test.wav", mimeType: "audio/wav", buffer: wav(0.4) },
        },
      });
      expect(response.ok()).toBeTruthy();
    }
    const requests = [];
    page.on("request", (r) => {
      if (r.method() === "GET" && r.url().includes("/playlist?"))
        requests.push(r.url());
    });
    await page.reload();
    await expect(page.locator(".playlist-track")).toHaveCount(10);
    const read = async () =>
      (
        await (
          await page.request.get(`${base}/playlist?limit=100`, { headers })
        ).json()
      ).items;
    const hidden = (await read()).slice(10).map((t) => t.note_id);
    if (random) await page.locator("#playlist-shuffle").click();
    await page.locator(".playlist-track-play").first().click();
    await expect
      .poll(async () => (await read()).reduce((n, t) => n + t.plays, 0), {
        timeout: 20000,
      })
      .toBe(10);
    await expect
      .poll(() =>
        page.locator("#playlist-audio").evaluate((a) => a.paused && a.ended),
      )
      .toBe(true);
    await expect(page.locator("#playlist-playback-status")).toContainText(
      "Fim dos áudios carregados",
    );
    expect(requests).toHaveLength(1);
    const stopped = await read();
    expect(
      stopped
        .filter((t) => hidden.includes(t.note_id))
        .every((t) => t.plays === 0),
    ).toBe(true);
    expect(stopped.filter((t) => t.plays === 1)).toHaveLength(10);
    await page
      .getByRole("button", { name: "Carregar mais 2", exact: true })
      .click();
    await expect(page.locator(".playlist-track")).toHaveCount(12);
    await expect(page.locator("#playlist-playback-status")).toBeHidden();
    await page.locator(".playlist-track-play").nth(10).click();
    await expect
      .poll(async () => (await read()).reduce((n, t) => n + t.plays, 0), {
        timeout: 10000,
      })
      .toBe(12);
    await expect
      .poll(() =>
        page.locator("#playlist-audio").evaluate((a) => a.paused && a.ended),
      )
      .toBe(true);
  });
}

test("custom listening goals above twenty persist and invalid values do not change the goal", async ({
  page,
}) => {
  const { base } = await setup(page, 8);
  await seedPlays(page, base, 10, true);
  await page.reload();
  await expect(
    page.locator("#playlist-completed-tracks .playlist-track"),
  ).toHaveCount(2);
  const goal = page.locator("#playlist-goal");
  await goal.fill("37");
  await goal.press("Tab");
  await expect(page.locator("#playlist-completed")).toBeHidden();
  await expect(page.locator("#playlist-tracks")).toContainText("10/37 escutas");
  await page.reload();
  await expect(goal).toHaveValue("37");
  await expect(page.locator("#playlist-tracks")).toContainText("10/37 escutas");
  for (const invalid of ["0", "-1", "2.5", ""]) {
    await goal.fill(invalid);
    await goal.press("Tab");
    expect(await goal.evaluate((input) => input.checkValidity())).toBe(false);
    await expect(page.locator("#playlist-tracks")).toContainText(
      "10/37 escutas",
    );
    expect(
      await page.evaluate(() => localStorage.getItem("mnemo.playlist.goal")),
    ).toBe("37");
  }
  await goal.fill("100000");
  await goal.press("Tab");
  await expect(page.locator("#playlist-tracks")).toContainText(
    "10/100000 escutas",
  );
  await expect(
    page.locator(".playlist-segments").first().locator("span"),
  ).toHaveCount(20);
  await goal.fill("1");
  await goal.press("Tab");
  await expect(
    page.locator("#playlist-completed-tracks .playlist-track"),
  ).toHaveCount(2);
});

test("completed first pages do not hide unfinished tracks on refresh or goal changes", async ({
  page,
}) => {
  const { base, headers } = await setup(page, 0.4);
  for (let index = 0; index < 23; index++) {
    const response = await page.request.post(`${base}/phrases/upload`, {
      headers,
      multipart: {
        question: `Priority audio ${index}`,
        answer: "Tradução",
        audio: { name: "test.wav", mimeType: "audio/wav", buffer: wav(0.4) },
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  const all = (
    await (
      await page.request.get(`${base}/playlist?limit=100`, { headers })
    ).json()
  ).items;
  for (const track of all.slice(0, 20)) {
    const response = await page.request.post(
      `${base}/playlist/${track.note_id}/progress`,
      {
        headers,
        data: {
          version: track.version,
          event_id: randomUUID(),
          position: 0,
          listened: 0,
          completed: true,
        },
      },
    );
    expect(response.ok()).toBeTruthy();
  }
  await page.reload();
  await expect(page.locator(".playlist-track")).toHaveCount(10);
  const goal = page.locator("#playlist-goal");
  await goal.fill("1");
  await goal.press("Tab");
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(5);
  await page.reload();
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(5);
  await expect(
    page.locator("#playlist-tracks .playlist-track-info strong"),
  ).toHaveText(all.slice(20).map((t) => t.question));
  await expect(page.locator("#playlist-pending-empty")).toBeHidden();
  await page.locator("#playlist-more").click();
  await expect(page.locator(".playlist-track")).toHaveCount(20);
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(5);
  await page.locator("#playlist-more").click();
  await expect(page.locator(".playlist-track")).toHaveCount(25);
  const ids = await page
    .locator(".playlist-track")
    .evaluateAll((rows) => rows.map((r) => r.dataset.noteId));
  expect(new Set(ids).size).toBe(25);
  await goal.fill("2");
  await goal.press("Tab");
  await expect(page.locator(".playlist-track")).toHaveCount(10);
  await expect(page.locator("#playlist-completed")).toBeHidden();
  await expect(
    page.locator("#playlist-tracks .playlist-track-info strong"),
  ).toHaveText(all.slice(0, 10).map((t) => t.question));
});

test("playlist keyboard shortcuts play, pause, seek and change tracks with discrete button hints", async ({
  page,
}) => {
  await setup(page, 20);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Space");
  await expect
    .poll(() =>
      page
        .locator("#playlist-audio")
        .evaluate((a) => !a.paused && a.currentTime > 0),
    )
    .toBe(true);
  await page.keyboard.press("Space");
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    true,
  );
  const paused = await page
    .locator("#playlist-audio")
    .evaluate((a) => a.currentTime);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeCloseTo(paused + 5, 1);
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeCloseTo(paused, 1);
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator("#playlist-title")).toHaveText("First audio");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.locator("#playlist-title")).toHaveText("Second audio");
  await page.keyboard.press("Space");
  await expect(page.locator("#playlist-play")).toHaveAttribute(
    "aria-label",
    "Reproduzir",
  );
  await expect(page.locator("#playlist-play kbd")).toHaveText("Espaço");
  await expect(page.locator("#playlist-backward kbd")).toHaveText("←");
  await expect(page.locator("#playlist-forward kbd")).toHaveText("→");
  await expect(page.locator("#playlist-next")).toHaveAttribute(
    "title",
    "Próxima faixa (Shift + →)",
  );
  const title = await page.locator("#playlist-title").textContent();
  await page.keyboard.press("Control+ArrowRight");
  await expect(page.locator("#playlist-title")).toHaveText(title);
  await page.screenshot({
    path: "/tmp/mnemo-playlist-shortcuts.png",
    fullPage: true,
  });
});

test("playlist shortcuts leave inputs, sliders, dialogs and drag handles to their own controls", async ({
  page,
}) => {
  await setup(page, 20);
  await page.locator(".playlist-track-play").first().click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.1);
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator("#playlist-title")).toHaveText("First audio");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(page.locator("#playlist-title")).toHaveText("Second audio");
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => !a.paused))
    .toBe(true);
  await page.locator("#playlist-goal").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Shift+ArrowRight");
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    false,
  );
  await expect(page.locator("#playlist-title")).toHaveText("Second audio");
  await page.locator("#playlist-volume").focus();
  await page.keyboard.press("Space");
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    false,
  );
  await page.locator("#profile-button").click();
  await page.keyboard.press("Space");
  await page.keyboard.press("Shift+ArrowRight");
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    false,
  );
  await expect(page.locator("#playlist-title")).toHaveText("Second audio");
  await page.keyboard.press("Escape");
  const handle = page.getByRole("button", {
    name: "Reordenar: Second audio",
    exact: true,
  });
  await handle.focus();
  await handle.press("Space");
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    false,
  );
  await handle.press("Escape");
  await page.locator("#playlist-play").click();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.evaluate(() =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        code: "Space",
        key: " ",
        repeat: true,
      }),
    ),
  );
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    true,
  );
});

test("automatic transitions wait, can be paused, and manual skipping cancels the gap", async ({
  page,
}) => {
  await setup(page, 0.5);
  await page.locator("#playlist-gap").selectOption("2");
  await page.locator(".playlist-track-play").first().click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Próximo áudio em",
  );
  await expect(page.locator("#playlist-play")).toHaveAttribute(
    "aria-label",
    "Pausar",
  );
  await page.locator("#playlist-play").click();
  await page.waitForTimeout(2300);
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Reprodução pausada",
  );
  expect(
    await page.locator("#playlist-audio").evaluate((a) => a.paused),
  ).toBeTruthy();
  await page.locator("#playlist-play").click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Fim da playlist",
  );
  await page.reload();
  await expect(page.locator("#playlist-gap")).toHaveValue("2");
  await page.locator(".playlist-track-play").first().click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Próximo áudio em",
  );
  await page.locator("#playlist-next").click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Fim da playlist",
  );
  await page.waitForTimeout(2300);
  expect(
    await page.locator("#playlist-audio").evaluate((a) => a.paused),
  ).toBeTruthy();
});

test("two second gap delays the next audio and excludes silence from listening time", async ({
  page,
}) => {
  const { base, headers } = await setup(page, 0.5);
  await page.locator("#playlist-gap").selectOption("2");
  await page.evaluate(() => {
    window.audioTimes = [];
    const a = document.getElementById("playlist-audio");
    for (const type of ["play", "ended"])
      a.addEventListener(type, () =>
        window.audioTimes.push({ type, time: performance.now() }),
      );
  });
  await page.locator(".playlist-track-play").first().click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Fim da playlist",
  );
  const events = await page.evaluate(() => window.audioTimes);
  expect(events[2].type).toBe("play");
  expect(events[2].time - events[1].time).toBeGreaterThanOrEqual(1950);
  await expect
    .poll(async () => {
      const data = await (
        await page.request.get(`${base}/playlist`, { headers })
      ).json();
      return data.items.reduce((n, t) => n + t.plays, 0);
    })
    .toBe(2);
  const data = await (
    await page.request.get(`${base}/playlist`, { headers })
  ).json();
  expect(data.listened).toBeLessThan(1.5);
});

test("repeat uses the gap and switching tabs cancels its scheduled playback", async ({
  page,
}) => {
  await setup(page, 0.5);
  await page.locator("#playlist-gap").selectOption("2");
  await page.locator("#playlist-repeat").evaluate((select) => {
    select.value = "one";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.locator(".playlist-track-play").first().click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Próximo áudio em",
  );
  await page
    .getByRole("tab", { name: "Biblioteca de áudios", exact: true })
    .click();
  await expect(page.locator("#playlist-total")).toHaveText("0");
  await page.waitForTimeout(2300);
  expect(
    await page
      .locator("#playlist-audio")
      .evaluate((a) => a.paused && !a.getAttribute("src")),
  ).toBeTruthy();
  await expect(page.locator("#playlist-gap")).toHaveValue("0");
});

test("card transcript follows the selected card and listening settings fit on mobile", async ({
  page,
}) => {
  await setup(page, 20);
  await expect(page.locator("#playlist-transcript-text")).toBeHidden();
  await page
    .getByRole("button", { name: "Mostrar transcrição", exact: true })
    .click();
  await expect(page.locator("#playlist-transcript-text")).toHaveText(
    "Second audio\n\nTradução",
  );
  await page.locator(".playlist-track-play").last().click();
  await expect(page.locator("#playlist-transcript-text")).toBeHidden();
  await page
    .getByRole("button", { name: "Mostrar transcrição", exact: true })
    .click();
  await expect(page.locator("#playlist-transcript-text")).toHaveText(
    "First audio\n\nTradução",
  );
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    false,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(
    page.getByRole("spinbutton", { name: "Meta por áudio", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Pausa entre áudios", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: "/tmp/mnemo-listening-settings-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: "/tmp/mnemo-listening-settings-desktop.png",
    fullPage: true,
  });
});

test("completed listening action plays only loaded completed tracks and fits small screens", async ({
  page,
}) => {
  const { base, headers } = await setup(page, 1.2);
  await seedPlays(page, base, 10);
  await page.reload();
  await expect(
    page.locator("#playlist-completed-tracks .is-completed"),
  ).toHaveCount(1);
  await expect(page.locator("#playlist-completed-tracks")).toContainText(
    "Escutas: 10",
  );
  await page
    .getByRole("button", { name: "Escutar áudios concluídos", exact: true })
    .click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => !a.paused))
    .toBe(true);
  await page.locator("#playlist-completed-tracks .playlist-track-play").click();
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    true,
  );
  await page.locator("#playlist-play").click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Fim da playlist",
  );
  await expect
    .poll(async () => {
      const data = await (
        await page.request.get(`${base}/playlist`, { headers })
      ).json();
      return data.items.map((t) => t.plays).sort((a, b) => a - b);
    })
    .toEqual([0, 11]);
  await page.setViewportSize({ width: 320, height: 812 });
  await expect(
    page.getByRole("button", {
      name: "Escutar áudios concluídos",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: "/tmp/mnemo-completed-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: "/tmp/mnemo-completed-desktop.png",
    fullPage: true,
  });
});

test("completed restart begins audio again without clearing listening progress", async ({
  page,
}) => {
  const { base } = await setup(page, 8);
  await seedPlays(page, base, 10);
  await page.reload();
  await page.locator("#playlist-completed-tracks .playlist-track-play").click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.8);
  await page
    .getByRole("button", { name: "Ouvir do início: Second audio", exact: true })
    .click();
  await expect
    .poll(() =>
      page
        .locator("#playlist-audio")
        .evaluate((a) => !a.paused && a.currentTime < 0.6),
    )
    .toBe(true);
  await expect(page.locator("#playlist-completed-tracks")).toContainText(
    "Escutas: 10",
  );
});

for (const mode of ["all", "shuffle", "one"]) {
  test(`normal ${mode} repeat stops at the goal without entering completed tracks`, async ({
    page,
  }) => {
    const { base, headers } = await setup(page, 0.6);
    await seedPlays(page, base, 9, true);
    await seedPlays(page, base, 1);
    await page.reload();
    await page.locator("#playlist-repeat").evaluate((s, mode) => {
      s.value = mode === "one" ? "one" : "all";
      s.dispatchEvent(new Event("change", { bubbles: true }));
    }, mode);
    if (mode === "shuffle") await page.locator("#playlist-shuffle").click();
    await page.locator("#playlist-tracks .playlist-track-play").click();
    await expect(page.locator("#playlist-playback-status")).toContainText(
      "Fim da playlist",
    );
    await page.waitForTimeout(1300);
    await page.locator("#playlist-play").click();
    await page.waitForTimeout(800);
    expect(
      await page.locator("#playlist-audio").evaluate((a) => a.paused),
    ).toBe(true);
    const data = await (
      await page.request.get(`${base}/playlist`, { headers })
    ).json();
    expect(data.items.map((t) => t.plays)).toEqual([10, 10]);
  });
}

test("a track reaching its goal does not cause the next unfinished track to be skipped", async ({
  page,
}) => {
  const { base, headers } = await setup(page, 0.6);
  await seedPlays(page, base, 9, true);
  await page.reload();
  await page.locator("#playlist-repeat").evaluate((s) => {
    s.value = "all";
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.locator("#playlist-tracks .playlist-track-play").first().click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Fim da playlist",
  );
  await expect
    .poll(async () => {
      const data = await (
        await page.request.get(`${base}/playlist`, { headers })
      ).json();
      return data.items.map((t) => t.plays);
    })
    .toEqual([10, 10]);
});
