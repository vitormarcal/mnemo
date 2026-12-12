const { test, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");
function wav(seconds = 1) {
  const size = Math.floor(8000 * seconds) * 2,
    bytes = Buffer.alloc(44 + size);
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
async function selectTranscript(page, start, end) {
  await page.locator("#playlist-transcript-text").evaluate(
    (element, { start, end }) => {
      function point(offset) {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (offset <= node.length) return [node, offset];
          offset -= node.length;
        }
        throw new Error("Transcript offset outside text");
      }
      const range = document.createRange();
      range.setStart(...point(start));
      range.setEnd(...point(end));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    },
    { start, end },
  );
}
async function open(page) {
  const profile = randomUUID();
  await page.addInitScript((profile) => {
    if (!localStorage.getItem("mnemo.learner"))
      localStorage.setItem("mnemo.learner", profile);
  }, profile);
  await page.goto("/playlist");
  await expect(page.locator("#playlist-total")).toHaveText("0");
  const base = `/web-api/learners/${profile}`,
    headers = { "X-Mnemo-Client": "web" };
  return { base, headers, profile };
}
async function library(page) {
  await page
    .getByRole("tab", { name: "Biblioteca de áudios", exact: true })
    .click();
  await expect(page.locator("#audio-library-add")).toBeVisible();
  await expect(page.locator("#playlist-loading")).toBeHidden();
}
async function add(page, files, description = "História curta · Inglês") {
  await page
    .getByRole("button", { name: "Adicionar áudios", exact: true })
    .click();
  await page.locator("#audio-library-files").setInputFiles(files);
  await page.locator("#audio-library-upload-description").fill(description);
  await page.locator("#audio-library-upload-save").click();
  await expect(page.locator("#audio-library-upload-dialog")).not.toBeVisible();
}
async function options(page, title, label) {
  const row = page.locator(".playlist-track").filter({
    has: page.locator(".playlist-track-info strong").filter({ hasText: title }),
  });
  await row.getByLabel(`Opções: ${title}`, { exact: true }).click();
  await row.getByRole("button", { name: label, exact: true }).click();
}

test("independent uploads have their own queue, progress and goal without creating flashcards", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { base, headers } = await open(page);
  const card = await page.request.post(`${base}/phrases/upload`, {
    headers,
    multipart: {
      question: "Card audio",
      answer: "Áudio do card",
      audio: { name: "card.wav", mimeType: "audio/wav", buffer: wav(0.9) },
    },
  });
  expect(card.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator("#playlist-total")).toHaveText("1");
  await library(page);
  await expect(page.locator("#playlist-total")).toHaveText("0");
  await expect(page.locator("#playlist-deck-filter")).toBeHidden();
  await add(page, [
    { name: "The Endless Tale.wav", mimeType: "audio/wav", buffer: wav(0.5) },
    { name: "Jack Hannaford.wav", mimeType: "audio/wav", buffer: wav(0.6) },
  ]);
  await expect(page.locator("#playlist-total")).toHaveText("2");
  await expect(page.locator(".playlist-track-info strong")).toHaveText([
    "Jack Hannaford",
    "The Endless Tale",
  ]);
  await page.locator("#playlist-goal").fill("3");
  await page.locator("#playlist-goal").press("Tab");
  await page.locator(".playlist-track-play").first().click();
  await expect
    .poll(async () => {
      const data = await (
        await page.request.get(`${base}/audio-library`, { headers })
      ).json();
      return data.items.reduce((n, t) => n + t.plays, 0);
    })
    .toBe(2);
  const cardQueue = await (
    await page.request.get(`${base}/playlist`, { headers })
  ).json();
  expect(cardQueue.items[0].plays).toBe(0);
  const dashboard = await (
    await page.request.get(`${base}/dashboard`, { headers })
  ).json();
  expect(dashboard.phrases).toBe(1);
  await page.getByRole("tab", { name: "Cards", exact: true }).click();
  await expect(page.locator("#playlist-total")).toHaveText("1");
  await expect(page.locator("#playlist-goal")).toHaveValue("10");
  await expect(page.locator(".playlist-track-info strong")).toHaveText(
    "Card audio",
  );
  await library(page);
  await expect(page.locator("#playlist-total")).toHaveText("2");
  await expect(page.locator("#playlist-goal")).toHaveValue("3");
  await page.reload();
  await expect(
    page.getByRole("tab", { name: "Biblioteca de áudios" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#playlist-total")).toHaveText("2");
  await page.screenshot({
    path: "/tmp/mnemo-independent-audio-library.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("library editing, removal, restoration and confirmed file deletion are distinct", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  await library(page);
  await add(page, { name: "Story.wav", mimeType: "audio/wav", buffer: wav(2) });
  await options(page, "Story", "Editar detalhes");
  await page.locator("#audio-library-title").fill("My story");
  await page.locator("#audio-library-description").fill("Listening practice");
  await page.locator("#audio-library-details-save").click();
  await expect(page.locator(".playlist-track-info strong")).toHaveText(
    "My story",
  );
  await options(page, "My story", "Remover da playlist");
  await expect(page.locator("#playlist-total")).toHaveText("0");
  await expect(page.locator("#playlist-restore")).toBeVisible();
  await page.locator("#playlist-restore").click();
  await expect(page.locator("#playlist-total")).toHaveText("1");
  await options(page, "My story", "Excluir arquivo");
  await page.locator("#audio-library-delete-cancel").click();
  await expect(page.locator("#playlist-total")).toHaveText("1");
  await options(page, "My story", "Excluir arquivo");
  await page.locator("#audio-library-delete-save").click();
  await expect(page.locator("#playlist-total")).toHaveText("0");
  const data = await (
    await page.request.get(`${base}/audio-library`, { headers })
  ).json();
  expect(data.items).toEqual([]);
});

test("uploads reject duplicates and fake audio, expose retry states and fit on mobile", async ({
  page,
}) => {
  await open(page);
  await library(page);
  await add(page, { name: "Story.wav", mimeType: "audio/wav", buffer: wav(1) });
  await page
    .getByRole("button", { name: "Adicionar áudios", exact: true })
    .click();
  await page.locator("#audio-library-files").setInputFiles([
    { name: "Duplicate.wav", mimeType: "audio/wav", buffer: wav(1) },
    {
      name: "Invalid.mp3",
      mimeType: "audio/mpeg",
      buffer: Buffer.from("not audio"),
    },
  ]);
  await page.locator("#audio-library-upload-save").click();
  await expect(page.locator("#audio-library-upload-error")).toBeVisible();
  await expect(page.locator("#audio-library-upload-files")).toContainText(
    "já está na sua biblioteca",
  );
  await expect(page.locator("#playlist-total")).toHaveText("1");
  await page.locator("#audio-library-upload-cancel").click();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: "/tmp/mnemo-independent-audio-mobile.png",
    fullPage: true,
  });
});

test("switching sources or profiles stops the old audio and retains progress in the correct queue", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  await library(page);
  await add(page, {
    name: "Long story.wav",
    mimeType: "audio/wav",
    buffer: wav(8),
  });
  await page.locator(".playlist-track-play").click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => a.currentTime))
    .toBeGreaterThan(0.4);
  await page.getByRole("tab", { name: "Cards", exact: true }).click();
  await expect(page.locator("#playlist-total")).toHaveText("0");
  expect(
    await page
      .locator("#playlist-audio")
      .evaluate((a) => a.paused && !a.getAttribute("src")),
  ).toBe(true);
  await expect
    .poll(async () => {
      const data = await (
        await page.request.get(`${base}/audio-library`, { headers })
      ).json();
      return data.items[0].listened;
    })
    .toBeGreaterThan(0.3);
  await library(page);
  await expect(page.locator("#playlist-total")).toHaveText("1");
  await page.locator("#profile-button").click();
  await page.locator("#learner-input").fill(randomUUID());
  await page.locator("#profile-form").evaluate((form) => form.requestSubmit());
  await expect(page.locator("#playlist-total")).toHaveText("0");
  await expect(page.locator("#playlist-empty")).toBeVisible();
});

test("library pagination and drag ordering prioritize unfinished standalone tracks", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  await library(page);
  for (let index = 0; index < 12; index++) {
    const response = await page.request.post(`${base}/audio-library/upload`, {
      headers,
      multipart: {
        title: `Story ${index}`,
        audio: {
          name: "story.wav",
          mimeType: "audio/wav",
          buffer: wav(2 + index / 10),
        },
      },
    });
    expect(response.ok()).toBeTruthy();
  }
  const all = await (
    await page.request.get(`${base}/audio-library?limit=100`, { headers })
  ).json();
  for (const track of all.items.slice(0, 7)) {
    await page.request.post(`${base}/audio-library/${track.id}/progress`, {
      headers,
      data: {
        version: track.version,
        event_id: randomUUID(),
        position: 0,
        listened: 0,
        completed: true,
      },
    });
  }
  await page.reload();
  await expect(page.locator("#playlist-total")).toHaveText("12");
  await page.locator("#playlist-goal").fill("1");
  await page.locator("#playlist-goal").press("Tab");
  await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(5);
  await expect(page.locator(".playlist-track")).toHaveCount(10);
  await page.locator("#playlist-more").click();
  await expect(page.locator(".playlist-track")).toHaveCount(12);
  const title = all.items[7].title;
  const handle = page.getByRole("button", {
    name: `Reordenar: ${title}`,
    exact: true,
  });
  await handle.focus();
  await handle.press("Space");
  await handle.press("ArrowDown");
  await handle.press("Space");
  await expect(
    page.locator("#playlist-tracks .playlist-track-info strong").nth(1),
  ).toHaveText(title);
  await page.reload();
  await expect(
    page.locator("#playlist-tracks .playlist-track-info strong").nth(1),
  ).toHaveText(title);
});

test("basic transcript is editable, safe text, collapsible and follows the selected library audio", async ({
  page,
}) => {
  await open(page);
  await library(page);
  await add(page, [
    { name: "Without transcript.wav", mimeType: "audio/wav", buffer: wav(20) },
    {
      name: "Goldilocks and the Three Bears.wav",
      mimeType: "audio/wav",
      buffer: wav(21),
    },
  ]);
  await expect(page.locator("#playlist-transcript")).toBeHidden();
  await options(page, "Goldilocks and the Three Bears", "Editar detalhes");
  const transcript =
    "One day, after they had made their beds, they took a walk in the woods.\n\n<b>This is plain text.</b>";
  await page.locator("#audio-library-transcript").fill(transcript);
  await page.locator("#audio-library-details-save").click();
  await expect(
    page.getByRole("button", { name: "Mostrar transcrição", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#playlist-transcript-text")).toBeHidden();
  await page
    .getByRole("button", { name: "Mostrar transcrição", exact: true })
    .click();
  await expect(page.locator("#playlist-transcript-text")).toHaveText(
    transcript,
  );
  await expect(page.locator("#playlist-transcript-text b")).toHaveCount(0);
  await page.locator(".playlist-track-play").first().click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => !a.paused))
    .toBe(true);
  await page
    .getByRole("button", { name: "Ocultar transcrição", exact: true })
    .click();
  expect(await page.locator("#playlist-audio").evaluate((a) => a.paused)).toBe(
    false,
  );
  await page
    .getByRole("button", { name: "Mostrar transcrição", exact: true })
    .click();
  await page.screenshot({
    path: "/tmp/mnemo-audio-transcript.png",
    fullPage: true,
  });
  await page.locator(".playlist-track-play").last().click();
  await expect(page.locator("#playlist-transcript")).toBeHidden();
  await page.locator(".playlist-track-play").first().click();
  await expect(page.locator("#playlist-transcript-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Mostrar transcrição", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Mostrar transcrição", exact: true })
    .click();
  await expect(page.locator("#playlist-transcript-text")).toHaveText(
    transcript,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.getByRole("tab", { name: "Cards", exact: true }).click();
  await expect(page.locator("#playlist-transcript")).toBeHidden();
});

for (const seconds of [5, 10])
  test(`library supports an independent ${seconds} second gap`, async ({
    page,
  }) => {
    await open(page);
    await page.locator("#playlist-gap").selectOption("2");
    await library(page);
    await expect(page.locator("#playlist-gap")).toHaveValue("0");
    await add(page, [
      { name: "One.wav", mimeType: "audio/wav", buffer: wav(0.4) },
      { name: "Two.wav", mimeType: "audio/wav", buffer: wav(0.5) },
    ]);
    await page.locator("#playlist-gap").selectOption(String(seconds));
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
      "Próximo áudio em",
    );
    await expect(page.locator("#playlist-playback-status")).toContainText(
      "Fim da playlist",
      { timeout: 15000 },
    );
    const events = await page.evaluate(() => window.audioTimes);
    expect(events[2].time - events[1].time).toBeGreaterThanOrEqual(
      seconds * 1000 - 50,
    );
    await page.reload();
    await expect(page.locator("#playlist-gap")).toHaveValue(String(seconds));
    await page.getByRole("tab", { name: "Cards", exact: true }).click();
    await expect(page.locator("#playlist-gap")).toHaveValue("2");
  });

test("library repeats unfinished audio up to its goal without entering completed audio", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  await library(page);
  await add(page, [
    { name: "Finished.wav", mimeType: "audio/wav", buffer: wav(0.5) },
    { name: "Practice.wav", mimeType: "audio/wav", buffer: wav(0.6) },
  ]);
  const data = await (
    await page.request.get(`${base}/audio-library`, { headers })
  ).json();
  const finished = data.items.find((t) => t.title === "Finished");
  for (let i = 0; i < 2; i++) {
    const response = await page.request.post(
      `${base}/audio-library/${finished.id}/progress`,
      {
        headers,
        data: {
          version: finished.version,
          event_id: randomUUID(),
          position: 0,
          listened: 0,
          completed: true,
        },
      },
    );
    expect(response.ok()).toBe(true);
  }
  await page.locator("#playlist-goal").fill("2");
  await page.locator("#playlist-goal").press("Tab");
  await expect(
    page.locator("#playlist-completed-tracks .playlist-track"),
  ).toHaveCount(1);
  await page.locator("#playlist-repeat").evaluate((s) => {
    s.value = "all";
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.locator("#playlist-tracks .playlist-track-play").click();
  await expect(page.locator("#playlist-playback-status")).toContainText(
    "Fim da playlist",
  );
  await page.waitForTimeout(800);
  const result = await (
    await page.request.get(`${base}/audio-library`, { headers })
  ).json();
  expect(result.items.map((t) => t.plays)).toEqual([2, 2]);
});

test("story image loads through authenticated proxy and opens at full size", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=",
    "base64",
  );
  const response = await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "story.wav", mimeType: "audio/wav", buffer: wav(20) },
      title: "Illustrated story",
      transcript: "A small scene.",
      image: `data:image/png;base64,${image.toString("base64")}`,
    },
  });
  expect(response.ok()).toBeTruthy();
  const track = await response.json();
  await page.route(/\/audio-library(?:\?|\/query)/, async (route) => {
    const result = await route.fetch();
    const data = await result.json();
    for (const item of data.items)
      item.image = "visual-library:c0902e4d-6d90-4f0b-a544-d6822fbf052d";
    await route.fulfill({ response: result, json: data });
  });
  const loaded = page.waitForResponse(
    `${base}/audio-library/${track.id}/image`,
  );
  await library(page);
  expect((await loaded).ok()).toBeTruthy();
  await expect(page.locator("#audio-library-cover")).toBeVisible();
  await expect(page.locator("#audio-library-image-open")).toBeEnabled();
  await page.locator("#audio-library-image-open").click();
  await expect(page.locator("#audio-library-image-dialog")).toBeVisible();
  await page.locator("#audio-library-image-zoom").click();
  await expect(page.locator("#audio-library-image-zoom")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("#audio-library-image-dialog")).not.toBeVisible();
});

for (const mobile of [false, true]) {
  test(`create a card from a story selection ${mobile ? "on mobile" : "on desktop"}`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const { base, headers } = await open(page);
    const transcript =
      "The little fox walked into the forest.\nIt was a beautiful morning.";
    const upload = await page.request.post(`${base}/audio-library/upload`, {
      headers,
      multipart: {
        audio: { name: "fox.wav", mimeType: "audio/wav", buffer: wav(30) },
        title: "The little fox",
        transcript,
      },
    });
    const story = await upload.json();
    const deck = await page.request
      .post(`${base}/decks`, {
        headers,
        data: { name: "Stories" },
      })
      .then((r) => r.json())
      .then((d) => d.id);
    await page.reload();
    await library(page);
    await page.locator("#playlist-transcript-toggle").click();
    await page.locator(".playlist-track-play").first().click();
    await expect
      .poll(() => page.locator("#playlist-audio").evaluate((a) => !a.paused))
      .toBe(true);
    await page.locator("#playlist-audio").evaluate((a) => {
      a.currentTime = 7;
    });
    const select = async (start, end) => {
      await selectTranscript(page, start, end);
      await expect(page.locator("#transcript-create-card")).toBeVisible();
    };
    await select(0, 38);
    await page.locator("#transcript-create-card").click();
    await expect(page.locator("#phrase-question")).toHaveValue(
      "The little fox walked into the forest.",
    );
    await expect(page.locator("#phrase-source")).toContainText(
      "The little fox",
    );
    await expect
      .poll(() => page.locator("#playlist-audio").evaluate((a) => a.paused))
      .toBe(true);
    const position = await page
      .locator("#playlist-audio")
      .evaluate((a) => a.currentTime);
    await page
      .locator("#phrase-answer")
      .fill("A pequena raposa entrou na floresta.");
    await expect(page.locator("#story-clip-enabled")).toBeChecked();
    await expect(page.locator("#story-clip-pin-start")).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
    await page.locator("#phrase-deck").selectOption(deck);
    const saved = page.waitForResponse(
      (r) =>
        r.url().endsWith("/phrases/upload") && r.request().method() === "POST",
    );
    await page.locator("#save-phrase").click();
    const card = await saved.then((r) => r.json());
    await expect(page.locator("#phrase-dialog")).not.toBeVisible();
    await expect(page.locator("#transcript-card-success")).toBeVisible();
    await expect(page.locator("#playlist-transcript-text")).toBeVisible();
    await expect(page.locator("#playlist-title")).toHaveText("The little fox");
    expect(
      await page.locator("#playlist-audio").evaluate((a) => a.currentTime),
    ).toBeCloseTo(position, 0);
    expect(card.note.source).toMatchObject({
      audio_id: story.id,
      title: "The little fox",
    });
    await page.locator("#transcript-view-card").click();
    await expect(page.locator("#phrase-question")).toHaveValue(
      "The little fox walked into the forest.",
    );
    await expect(page.locator("#phrase-source")).toContainText(
      "The little fox",
    );
    await page.keyboard.press("Escape");
    await select(39, transcript.length);
    await page.locator("#transcript-create-card").click();
    await expect(page.locator("#phrase-deck")).toHaveValue(deck);
    await expect(page.locator("#story-clip-enabled")).toBeChecked();
    await expect(page.locator("#story-clip-pin-start")).toHaveAttribute(
      "aria-valuenow",
      "5",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator("#playlist-transcript-text")).toBeVisible();
    await page.locator("#transcript-view-card").click();
    await page.locator("#phrase-source a").click();
    await expect(page.locator("#playlist-title")).toHaveText("The little fox");
    await expect(page.locator("#playlist-transcript-text")).toBeVisible();
    await expect
      .poll(() => page.locator("#playlist-audio").evaluate((a) => a.paused))
      .toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}

test("story selections enforce card length and reuse duplicate validation", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  const sentence = "An existing sentence.";
  await page.request.post(`${base}/phrases`, {
    headers,
    data: { question: sentence, answer: "Uma frase existente." },
  });
  await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "story.wav", mimeType: "audio/wav", buffer: wav(10) },
      title: "Long story",
      transcript: sentence + "\n" + "x".repeat(2001),
    },
  });
  await library(page);
  await page.locator("#playlist-transcript-toggle").click();
  const select = async (length) => {
    await page
      .locator("#playlist-transcript-text")
      .evaluate((element, length) => {
        const range = document.createRange();
        range.setStart(element.firstChild, 0);
        range.setEnd(element.firstChild, length);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      }, length);
  };
  await select(2001);
  await expect(page.locator("#transcript-create-card")).toBeDisabled();
  await expect(page.locator("#transcript-selection-count")).toHaveText(
    "Selecione até 2.000 caracteres.",
  );
  await select(sentence.length);
  await expect(page.locator("#transcript-create-card")).toHaveText(
    "Editar card",
  );
  await expect(page.locator("#transcript-selection-count")).toHaveText(
    "Esta frase já tem um card.",
  );
  await page.locator("#transcript-create-card").click();
  await expect(page.locator("#phrase-question")).toHaveValue(sentence);
  await page.locator("#phrase-answer").fill("Uma tradução revisada.");
  const saved = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/edit-upload"),
  );
  await page.locator("#phrase-form").evaluate((form) => form.requestSubmit());
  expect((await saved).status()).toBe(200);
  await expect(page.locator("#phrase-dialog")).not.toBeVisible();
  const phrases = await (
    await page.request.get(`${base}/phrases`, { headers })
  ).json();
  expect(phrases.items).toHaveLength(1);
  expect(phrases.items[0].note.content.answer).toBe("Uma tradução revisada.");
});

test("a selected story sentence can use a precisely marked original audio clip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { base, headers } = await open(page);
  const original = wav(12);
  const uploaded = await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: {
        name: "clip-story.wav",
        mimeType: "audio/wav",
        buffer: original,
      },
      title: "Clipped story",
      transcript: "A little story.",
    },
  });
  const story = await uploaded.json();
  await library(page);
  await page.locator("#playlist-transcript-toggle").click();
  await page.locator("#playlist-transcript-text").evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.locator("#transcript-create-card").click();
  await page.locator("#phrase-answer").fill("Uma pequena história.");
  await page.locator("#phrase-reverse").check();
  await page.locator("#story-clip-enabled").check();
  await expect(page.locator("#story-clip-pin-start")).toBeEnabled();
  await expect(page.locator("#generate-audio")).toBeDisabled();
  await expect(page.locator("#phrase-audio")).toBeDisabled();
  await expect(
    page.getByRole("slider", { name: "Início do trecho", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("slider", { name: "Fim do trecho", exact: true }),
  ).toBeVisible();
  await page.locator("#story-clip-timeline").scrollIntoViewIfNeeded();
  const timeline = await page.locator("#story-clip-timeline").boundingBox();
  for (const [edge, time] of [
    ["start", 1],
    ["end", 3],
  ]) {
    const handle = await page.locator("#story-clip-pin-" + edge).boundingBox();
    await page.mouse.move(
      handle.x + handle.width / 2,
      handle.y + handle.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      timeline.x + 16 + ((timeline.width - 32) * time) / 12,
      handle.y + handle.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await expect(page.locator("#story-clip-pin-" + edge)).toHaveAttribute(
      "aria-valuenow",
      String(time),
    );
  }
  await page.locator("#story-clip-pin-end").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#story-clip-end")).toHaveText("0:02.9");
  await page.keyboard.press("Home");
  expect(
    Number(
      await page.locator("#story-clip-pin-end").getAttribute("aria-valuenow"),
    ),
  ).toBeGreaterThan(
    Number(
      await page.locator("#story-clip-pin-start").getAttribute("aria-valuenow"),
    ),
  );
  await page.locator("#story-clip-audio").evaluate((a) => {
    a.currentTime = 1;
  });
  await page.locator("#story-clip-mark-start").click();
  await expect(page.locator("#story-clip-start")).toHaveText("0:01.0");
  await page.locator("#story-clip-audio").evaluate((a) => {
    a.currentTime = 2.2;
  });
  await page.locator("#story-clip-mark-end").click();
  await page
    .getByRole("button", { name: "Antecipar fim em 0,1 segundo", exact: true })
    .click();
  await expect(page.locator("#story-clip-end")).toHaveText("0:02.1");
  await page.locator("#story-clip-preview").click();
  await expect
    .poll(() => page.locator("#story-clip-audio").evaluate((a) => !a.paused))
    .toBe(true);
  await expect
    .poll(() => page.locator("#story-clip-audio").evaluate((a) => a.paused))
    .toBe(true);
  expect(
    await page.locator("#story-clip-audio").evaluate((a) => a.currentTime),
  ).toBeLessThan(2.5);
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/phrases/upload") && r.request().method() === "POST",
  );
  await page.locator("#save-phrase").click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const card = await response.json();
  expect(card.note.reverse_enabled).toBe(true);
  await expect(page.locator("#phrase-dialog")).not.toBeVisible();
  const audio = await page.request.get(`${base}/notes/${card.note.id}/audio`, {
    headers,
  });
  expect(audio.ok()).toBeTruthy();
  const bytes = await audio.body();
  expect(bytes.length).toBeLessThan(original.length);
  const duration = await page.evaluate(async (encoded) => {
    const data = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([data], { type: "audio/mpeg" }));
    const audio = new Audio(url);
    try {
      return await new Promise((resolve, reject) => {
        audio.onloadedmetadata = () => resolve(audio.duration);
        audio.onerror = reject;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }, bytes.toString("base64"));
  expect(duration).toBeGreaterThan(1);
  expect(duration).toBeLessThan(1.4);
  const preserved = await page.request.get(
    `${base}/audio-library/${story.id}/audio`,
    { headers },
  );
  expect(await preserved.body()).toEqual(original);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("trim pins support touch dragging and zoom on long stories", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { base, headers } = await open(page);
  await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "long.wav", mimeType: "audio/wav", buffer: wav(90) },
      title: "Long story",
      transcript: "Touch to select this sentence.",
    },
  });
  await library(page);
  await page.locator("#playlist-transcript-toggle").click();
  await page.locator("#playlist-transcript-text").evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.locator("#transcript-create-card").click();
  await page.locator("#story-clip-enabled").check();
  await expect(page.locator("#story-clip-pin-start")).toBeEnabled();
  await expect(page.locator("#story-clip-view-end")).toHaveText("0:20.0");
  await page.locator("#story-clip-zoom").click();
  await expect(page.locator("#story-clip-view-end")).toHaveText("1:30.0");
  await page.locator("#story-clip-zoom").click();
  await expect(page.locator("#story-clip-view-end")).toHaveText("0:20.0");
  await page.locator("#story-clip-timeline").scrollIntoViewIfNeeded();
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  });
  const timeline = await page.locator("#story-clip-timeline").boundingBox();
  for (const [edge, time] of [
    ["start", 1],
    ["end", 6],
  ]) {
    const pin = await page.locator("#story-clip-pin-" + edge).boundingBox();
    const startX = pin.x + pin.width / 2,
      y = pin.y + pin.height / 2;
    const endX = timeline.x + 16 + ((timeline.width - 32) * time) / 20;
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: startX, y, id: 1 }],
    });
    for (let step = 1; step <= 8; step++)
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: startX + ((endX - startX) * step) / 8, y, id: 1 }],
      });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(page.locator("#story-clip-pin-" + edge)).toHaveAttribute(
      "aria-valuenow",
      String(time),
    );
  }
  await page
    .getByRole("button", { name: "Adiar fim em 0,1 segundo", exact: true })
    .click();
  await expect(page.locator("#story-clip-end")).toHaveText("0:06.1");
  await page
    .locator("#story-clip-section")
    .screenshot({ path: "/tmp/mnemo-trim-mobile.png" });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

for (const end of [2, 4]) {
  test(`saved transcript anchors highlight the exact occurrence and continue after the ${end}s boundary`, async ({
    page,
  }) => {
    const { base, headers } = await open(page);
    const transcript = "🙂 Repeated words. Middle section. Repeated words.";
    await page.request.post(`${base}/audio-library/upload`, {
      headers,
      multipart: {
        audio: { name: "other.wav", mimeType: "audio/wav", buffer: wav(3) },
        title: "Other story",
      },
    });
    const uploaded = await page.request.post(`${base}/audio-library/upload`, {
      headers,
      multipart: {
        audio: { name: "story.wav", mimeType: "audio/wav", buffer: wav(4) },
        title: "Repeated story",
        transcript,
      },
    });
    const story = await uploaded.json();
    await library(page);
    await page.locator("#playlist-transcript-toggle").click();
    const text = "Repeated words.",
      start = transcript.lastIndexOf(text);
    await selectTranscript(page, start, start + text.length);
    await page.locator("#transcript-create-card").click();
    await page.locator("#phrase-question").fill("A custom card front.");
    await page.locator("#phrase-answer").fill("Uma frente personalizada.");
    await page.locator("#phrase-reverse").check();
    await page.locator("#story-clip-enabled").check();
    await expect(page.locator("#story-clip-pin-start")).toBeEnabled();
    await page.locator("#story-clip-pin-start").focus();
    await page.keyboard.press("Home");
    for (let step = 0; step < 10; step++)
      await page.keyboard.press("ArrowRight");
    await page.locator("#story-clip-pin-end").focus();
    if (end === 4) await page.keyboard.press("End");
    else {
      await page.keyboard.press("Home");
      for (let step = 0; step < 9; step++)
        await page.keyboard.press("ArrowRight");
    }
    await expect(page.locator("#story-clip-pin-start")).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    await expect(page.locator("#story-clip-pin-end")).toHaveAttribute(
      "aria-valuenow",
      String(end),
    );
    const saved = page.waitForResponse((r) =>
      r.url().endsWith("/phrases/upload"),
    );
    await page.locator("#save-phrase").click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const card = await response.json();
    const anchorStart = Array.from(transcript.slice(0, start)).length;
    expect(card.note.source.anchor).toEqual({
      start: anchorStart,
      end: anchorStart + text.length,
      text,
      version: story.transcript_version,
    });
    expect(card.note.source.clip).toEqual({ start: 1, end });
    await expect(page.locator(".transcript-card-mark")).toHaveCount(1);
    await expect(page.locator(".transcript-card-mark")).toHaveText(text);
    expect(await page.locator("#playlist-transcript-text").textContent()).toBe(
      transcript,
    );
    await page.reload();
    await expect(page.locator("#playlist-title")).toHaveText("Repeated story");
    await page.locator("#playlist-transcript-toggle").click();
    await expect(page.locator(".transcript-card-mark")).toHaveCount(1);
    await selectTranscript(page, start, start + text.length);
    await expect(page.locator("#transcript-create-card")).toHaveText(
      "Editar card",
    );
    await expect(page.locator("#transcript-selection-count")).toHaveText(
      "Esta frase já tem um card.",
    );
    await page.locator("#transcript-create-card").click();
    await expect(page.locator("#phrase-dialog")).toBeVisible();
    await expect(page.locator("#phrase-question")).toHaveValue(
      "A custom card front.",
    );
    await page.locator('[data-close="phrase-dialog"]').first().click();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await page
      .getByRole("button", { name: "Repetição: desligada", exact: true })
      .click();
    await page.locator(".transcript-card-mark").click();
    await expect
      .poll(() =>
        page.locator("#playlist-audio").evaluate((audio) => !audio.paused),
      )
      .toBe(true);
    expect(
      await page
        .locator("#playlist-audio")
        .evaluate((audio) => audio.currentTime),
    ).toBeGreaterThanOrEqual(0.95);
    await expect(page.locator(".transcript-card-mark")).toHaveClass(
      /is-playing/,
    );
    if (end === 2) {
      await expect
        .poll(() =>
          page
            .locator("#playlist-audio")
            .evaluate((audio) => audio.currentTime),
        )
        .toBeGreaterThan(2.2);
      expect(
        await page.locator("#playlist-audio").evaluate((audio) => audio.paused),
      ).toBe(false);
      await expect(page.locator(".transcript-card-mark")).not.toHaveClass(
        /is-playing/,
      );
    }
    await expect(page.locator("#playlist-title")).toHaveText("Other story", {
      timeout: 7000,
    });
    await page.reload();
    await expect(page.locator("#playlist-title")).toHaveText("Repeated story");
    await page.locator("#playlist-transcript-toggle").click();
    await selectTranscript(page, start, start + text.length);
    await expect(page.locator("#transcript-play-selection")).toBeVisible();
    await page.locator("#transcript-play-selection").click();
    await expect
      .poll(() =>
        page.locator("#playlist-audio").evaluate((audio) => !audio.paused),
      )
      .toBe(true);
    await expect(page.locator("#playlist-title")).toHaveText("Other story", {
      timeout: 7000,
    });
  });
}

test("normal story playback highlights timed transcript text and tracks seeking and pause", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "other.wav", mimeType: "audio/wav", buffer: wav(2) },
      title: "Other story",
      transcript: "Other text.",
    },
  });
  const transcript = "Before. Timed sentence. After.";
  const uploaded = await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "timed.wav", mimeType: "audio/wav", buffer: wav(6) },
      title: "Timeline story",
      transcript,
    },
  });
  const story = await uploaded.json();
  const text = "Timed sentence.",
    start = transcript.indexOf(text);
  const created = await page.request.post(`${base}/phrases`, {
    headers,
    data: {
      question: text,
      answer: "Frase com tempo.",
      source_audio_id: story.id,
      source_anchor: {
        start,
        end: start + text.length,
        text,
        version: story.transcript_version,
      },
      source_clip: { start: 1, end: 3 },
    },
  });
  expect(created.status()).toBe(201);
  await library(page);
  await page.locator("#playlist-transcript-toggle").click();
  const mark = page.locator(".transcript-card-mark");
  await expect(mark).toHaveText(text);
  await expect(page.locator("#transcript-show-cards")).not.toBeChecked();
  await expect(mark).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(mark).toHaveCSS("border-bottom-width", "0px");
  await page.locator("#transcript-show-cards").check();
  await expect(mark).toHaveCSS("background-color", "rgb(220, 238, 229)");
  await page.locator("#transcript-show-cards").uncheck();
  await expect(mark).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(mark).not.toHaveClass(/is-playing/);
  await page
    .getByRole("button", { name: "Ouvir: Timeline story", exact: true })
    .click();
  await expect
    .poll(() => page.locator("#playlist-audio").evaluate((a) => !a.paused))
    .toBe(true);
  await expect(mark).not.toHaveClass(/is-playing/);
  await expect(mark).toHaveClass(/is-playing/);
  await expect(mark).toHaveAttribute("aria-current", "true");
  await expect(mark).toHaveCSS("background-color", "rgb(220, 238, 229)");
  await expect(mark).toHaveCSS("border-bottom-width", "0px");
  await page.locator("#playlist-audio").evaluate((a) => {
    a.currentTime = 4;
  });
  await expect(mark).not.toHaveClass(/is-playing/);
  await page.locator("#playlist-audio").evaluate((a) => {
    a.currentTime = 2;
  });
  await expect(mark).toHaveClass(/is-playing/);
  await page.locator("#playlist-play").click();
  await expect(mark).not.toHaveClass(/is-playing/);
  await expect(mark).not.toHaveAttribute("aria-current", "true");
  await expect(mark).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.locator("#transcript-show-cards").check();
  await expect(mark).toHaveCSS("background-color", "rgb(220, 238, 229)");
  await page.locator("#transcript-show-cards").uncheck();
  await expect(mark).toBeVisible();
  await page.locator("#playlist-play").click();
  await expect(mark).toHaveClass(/is-playing/);
  await page
    .getByRole("button", { name: "Ouvir: Other story", exact: true })
    .click();
  await expect(page.locator("#playlist-title")).toHaveText("Other story");
  await expect(page.locator(".transcript-card-mark.is-playing")).toHaveCount(0);
});

test("card audio can be replaced by upload with preview, validation and conflict protection", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  const original = wav(1),
    replacement = wav(2);
  const created = await page.request.post(`${base}/phrases/upload`, {
    headers,
    multipart: {
      question: "A recorded phrase.",
      answer: "Uma frase gravada.",
      reverse: "true",
      audio: { name: "original.wav", mimeType: "audio/wav", buffer: original },
    },
  });
  expect(created.status()).toBe(201);
  const card = await created.json(),
    audioPath = `${base}/notes/${card.note.id}/audio`;
  const readCards = async () => {
    const items = await page.request
      .get(`${base}/phrases`, { headers })
      .then((r) => r.json())
      .then((r) => r.items);
    return items.map(({ card }) => ({
      id: card.id,
      version: card.version,
      state: card.state,
      interval_days: card.interval_days,
      lapses: card.lapses,
      deck_id: card.deck_id,
      suspended: card.suspended,
    }));
  };
  const before = await readCards();
  await page.goto("/frases");
  await page.getByRole("button", { name: "Trocar áudio", exact: true }).click();
  await page.locator("#speech-audio-mode").selectOption("upload");
  await expect(page.locator("#speech-generation-fields")).toBeHidden();
  await page.locator("#speech-upload-file").setInputFiles({
    name: "invalid.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not audio"),
  });
  const failed = page.waitForResponse((r) => r.url().endsWith("/audio/upload"));
  await page.locator("#speech-save").click();
  expect((await failed).status()).toBe(422);
  await expect(page.locator("#speech-dialog")).toBeVisible();
  await expect(page.locator("#speech-error")).toBeVisible();
  expect(
    await page.request.get(audioPath, { headers }).then((r) => r.body()),
  ).toEqual(original);
  await page.locator("#speech-upload-file").setInputFiles({
    name: "replacement.wav",
    mimeType: "audio/wav",
    buffer: replacement,
  });
  await expect(page.locator("#speech-upload-preview")).toBeVisible();
  await expect
    .poll(() =>
      page.locator("#speech-upload-preview").evaluate((a) => a.duration),
    )
    .toBe(2);
  const saved = page.waitForResponse((r) => r.url().endsWith("/audio/upload"));
  await page.locator("#speech-save").click();
  const updatedResponse = await saved;
  expect(updatedResponse.status()).toBe(200);
  const updated = await updatedResponse.json();
  await expect(page.locator("#speech-dialog")).toBeHidden();
  expect(
    await page.request.get(audioPath, { headers }).then((r) => r.body()),
  ).toEqual(replacement);
  expect(await readCards()).toEqual(before);
  expect(updated.reverse_enabled).toBe(true);
  await page
    .getByRole("button", { name: "Trocar áudio da resposta", exact: true })
    .click();
  await expect(page.locator("#speech-upload-file")).toHaveValue("");
  await page.locator("#speech-audio-mode").selectOption("upload");
  await page.locator("#speech-upload-file").setInputFiles({
    name: "another.wav",
    mimeType: "audio/wav",
    buffer: wav(3),
  });
  const edited = await page.request.patch(`${base}/notes/${card.note.id}`, {
    headers,
    data: {
      question: "A recorded phrase.",
      answer: "Uma frase gravada.",
      explanation: "Changed elsewhere.",
      expected_revision: updated.revision,
    },
  });
  expect(edited.ok()).toBeTruthy();
  const conflict = page.waitForResponse((r) =>
    r.url().endsWith("/audio/upload"),
  );
  await page.locator("#speech-save").click();
  expect((await conflict).status()).toBe(409);
  await expect(page.locator("#speech-dialog")).toBeVisible();
  expect(
    await page.request.get(audioPath, { headers }).then((r) => r.body()),
  ).toEqual(replacement);
  expect(await readCards()).toEqual(before);
});

test("editing a transcript card reloads saved pins and replaces audio without creating new cards", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { base, headers } = await open(page);
  const text = "A story sentence.";
  const uploaded = await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "story.wav", mimeType: "audio/wav", buffer: wav(6) },
      title: "Editable story",
      transcript: text,
    },
  });
  const story = await uploaded.json();
  const anchor = {
    start: 0,
    end: text.length,
    text,
    version: story.transcript_version,
  };
  const created = await page.request.post(`${base}/phrases`, {
    headers,
    data: {
      question: text,
      answer: "Uma frase.",
      explanation: "An explanation.",
      reverse: true,
      source_audio_id: story.id,

      source_clip: { start: 1, end: 3 },
    },
  });
  expect(created.status()).toBe(201);
  const original = await created.json();
  expect(original.note.source.anchor).toBeUndefined();
  await library(page);
  await page.locator("#playlist-transcript-toggle").click();
  async function edit() {
    await selectTranscript(page, 0, text.length);
    await expect(page.locator("#transcript-create-card")).toHaveText(
      "Editar card",
    );
    await page.locator("#transcript-create-card").click();
    await expect(page.locator("#phrase-dialog-title")).toHaveText(
      "Editar frase",
    );
  }
  await edit();
  await expect(page.locator("#phrase-question")).toHaveValue(text);
  await expect(page.locator("#phrase-answer")).toHaveValue("Uma frase.");
  await expect(page.locator("#phrase-explanation")).toHaveValue(
    "An explanation.",
  );
  await expect(page.locator("#phrase-reverse")).toBeChecked();
  await expect(page.locator("#phrase-reverse")).toBeDisabled();
  await expect(page.locator("#phrase-current-audio")).toBeVisible();
  await expect(page.locator("#story-clip-enabled")).toBeChecked();
  await expect(page.locator("#story-clip-pin-start")).toHaveAttribute(
    "aria-valuenow",
    "1",
  );
  await expect(page.locator("#story-clip-pin-end")).toHaveAttribute(
    "aria-valuenow",
    "3",
  );
  const unchangedResponse = page.waitForResponse((r) =>
    r.url().endsWith("/edit-upload"),
  );
  await page.locator("#save-phrase").click();
  const unchanged = await unchangedResponse;
  expect(unchanged.status()).toBe(200);
  const linked = await unchanged.json();
  expect(linked.revision).toBe(original.note.revision);
  expect(linked.source.anchor).toEqual(anchor);
  await expect(page.locator("#phrase-dialog")).not.toBeVisible();
  await expect(page.locator(".transcript-card-mark")).toHaveText(text);
  await edit();
  await expect(page.locator("#story-clip-controls")).toBeEnabled();
  await page.locator('[data-clip-edge="start"][data-clip-step="0.1"]').click();
  await page.locator('[data-clip-edge="end"][data-clip-step="0.1"]').click();
  await page.locator("#phrase-answer").fill("Uma tradução revisada.");
  async function save() {
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/edit-upload"),
    );
    await page.locator("#save-phrase").click();
    return await response;
  }
  const recut = await save();
  expect(recut.status()).toBe(200);
  const updated = await recut.json();
  expect(updated.id).toBe(original.note.id);
  expect(updated.source.anchor).toEqual(anchor);
  expect(updated.source.clip).toEqual({ start: 1.1, end: 3.1 });
  await expect(page.locator("#phrase-dialog")).not.toBeVisible();
  await edit();
  await expect(page.locator("#story-clip-pin-start")).toHaveAttribute(
    "aria-valuenow",
    "1.1",
  );
  await expect(page.locator("#story-clip-pin-end")).toHaveAttribute(
    "aria-valuenow",
    "3.1",
  );
  // A concurrent edit must reject the entire submitted change, including the new audio.
  await page.request.patch(`${base}/notes/${updated.id}`, {
    headers,
    data: {
      question: updated.content.question,
      answer: "Changed elsewhere.",
      expected_revision: updated.revision,
    },
  });
  await page.locator('[data-clip-edge="end"][data-clip-step="0.1"]').click();
  expect((await save()).status()).toBe(409);
  await expect(page.locator("#phrase-dialog")).toBeVisible();
  await expect(page.locator("#form-error")).toBeVisible();
  await page.locator('[data-close="phrase-dialog"]').first().click();
  const live = await (
    await page.request.get(`${base}/notes/${updated.id}`, { headers })
  ).json();
  expect(live.source.clip).toEqual({ start: 1.1, end: 3.1 });
  await edit();
  await expect(page.locator("#phrase-answer")).toHaveValue(
    "Changed elsewhere.",
  );
  await page.locator("#story-clip-enabled").uncheck();
  const replacement = wav(1.5);
  await page.locator("#phrase-audio").setInputFiles({
    name: "replacement.wav",
    mimeType: "audio/wav",
    buffer: replacement,
  });
  const replaced = await save();
  expect(replaced.status()).toBe(200);
  expect((await replaced.json()).source.clip).toBeUndefined();
  await expect(page.locator("#phrase-dialog")).not.toBeVisible();
  const media = await page.request.get(`${base}/notes/${updated.id}/audio`, {
    headers,
  });
  expect(await media.body()).toEqual(replacement);
  const phrases = await (
    await page.request.get(`${base}/phrases`, { headers })
  ).json();
  expect(phrases.items).toHaveLength(2);
  expect(new Set(phrases.items.map((p) => p.note.id)).size).toBe(1);
  await edit();
  await expect(page.locator("#story-clip-enabled")).not.toBeChecked();
  await expect(page.locator("#generate-audio")).not.toBeChecked();
  await page.locator("#generate-audio").check();
  expect((await save()).status()).toBe(200);
  await expect(page.locator("#phrase-dialog")).not.toBeVisible();
  // A later creation must start fresh, with neither editing mode nor previous audio.
  await selectTranscript(page, 0, 7);
  await page.locator("#transcript-create-card").click();
  await expect(page.locator("#phrase-dialog-title")).toHaveText(
    "Adicionar frase",
  );
  await expect(page.locator("#phrase-answer")).toHaveValue("");
  await expect(page.locator("#phrase-reverse")).toBeEnabled();
  await expect(page.locator("#phrase-current-audio")).toBeHidden();
});

for (const source of ["cards", "library"]) {
  test(`playlist sorting uses full history, filters and pagination for ${source}`, async ({
    page,
  }) => {
    const { base, headers } = await open(page);
    const endpoint = source === "library" ? "audio-library" : "playlist";
    for (let index = 0; index < 12; index++) {
      const title = `Sort ${String(index).padStart(2, "0")}`;
      const created = await page.request.post(
        `${base}/${source === "library" ? "audio-library/upload" : "phrases/upload"}`,
        {
          headers,
          multipart: {
            audio: {
              name: "sort.wav",
              mimeType: "audio/wav",
              buffer: wav(index + 1),
            },
            ...(source === "library"
              ? { title }
              : { question: title, answer: "Tradução" }),
          },
        },
      );
      expect(created.status()).toBe(201);
    }
    const all = await (
      await page.request.get(
        `${base}/${endpoint}?limit=100&sort=oldest&goal=10`,
        { headers },
      )
    ).json();
    const items = all.items;
    for (const [index, count] of [
      [0, 2],
      [1, 4],
      [2, 10],
      [3, 0],
    ]) {
      const item = items[index];
      for (let play = 0; play < Math.max(1, count); play++) {
        const response = await page.request.post(
          `${base}/${endpoint}/${item.note_id || item.id}/progress`,
          {
            headers,
            data: {
              version: item.version,
              event_id: randomUUID(),
              position: 0.5,
              listened: 0.5,
              completed: count > 0,
              duration: index + 1,
            },
          },
        );
        expect(response.ok()).toBe(true);
      }
    }
    if (source === "library") await library(page);
    else await page.locator("#playlist-reload").click();
    await expect(page.locator("#playlist-loading")).toBeHidden();
    const names = () =>
      page
        .locator("#playlist-tracks .playlist-track-info strong")
        .allTextContents();
    async function sort(value) {
      const response = page.waitForResponse(
        (r) =>
          r.request().method() === "GET" &&
          r.url().includes(`${endpoint}?`) &&
          new URL(r.url()).searchParams.get("sort") === value,
      );
      await page.locator("#playlist-sort").selectOption(value);
      expect((await response).status()).toBe(200);
      await expect(page.locator("#playlist-loading")).toBeHidden();
    }
    await sort("most_played");
    expect(await names()).toEqual(["Sort 01", "Sort 00", "Sort 03"]);
    await expect(page.locator("#playlist-completed")).toBeHidden();
    await sort("least_played");
    expect(await names()).toEqual(["Sort 03", "Sort 00", "Sort 01"]);
    await sort("oldest");
    expect((await names())[0]).toBe("Sort 00");
    await sort("newest");
    expect((await names())[0]).toBe("Sort 11");
    const continuation = page.waitForResponse((r) =>
      r.url().endsWith(`/${endpoint}/query`),
    );
    await page.locator("#playlist-more").click();
    expect((await continuation).status()).toBe(200);
    await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(
      11,
    );
    expect((await names()).at(-1)).toBe("Sort 00");
    await sort("unheard");
    expect(await names()).toEqual([
      "Sort 11",
      "Sort 10",
      "Sort 09",
      "Sort 08",
      "Sort 07",
      "Sort 06",
      "Sort 05",
      "Sort 04",
    ]);
    await page.reload();
    await expect(page.locator("#playlist-sort")).toHaveValue("unheard");
    await expect(page.locator("#playlist-tracks .playlist-track")).toHaveCount(
      8,
    );
    await sort("manual");
    await expect(page.locator(".playlist-drag-handle").first()).toBeEnabled();
  });
}

test("failed progress backs off and focus does not duplicate pending annotations", async ({
  page,
}) => {
  const { base, profile, headers } = await open(page);
  await library(page);
  await add(page, [
    { name: "retry.wav", mimeType: "audio/wav", buffer: wav(2) },
  ]);
  const data = await (
    await page.request.get(`${base}/audio-library`, { headers })
  ).json();
  const track = data.items[0];
  await page.evaluate(
    ({ profile, track }) => {
      const event = {
        scope: { learner: profile, source: "library", deckId: "" },
        note_id: track.id,
        body: {
          event_id: crypto.randomUUID(),
          version: track.version,
          position: 0,
          listened: 1,
          completed: false,
          duration: 2,
        },
      };
      localStorage.setItem(
        `mnemo.playlist.event.${event.body.event_id}`,
        JSON.stringify(event),
      );
    },
    { profile, track },
  );
  let progressRequests = 0;
  let annotationRequests = 0;
  const eventIds = new Set();
  await page.route("**/audio-library/*/progress", async (route) => {
    progressRequests++;
    eventIds.add(route.request().postDataJSON().event_id);
    await route.abort();
  });
  await page.route("**/audio-library/*/annotations", async (route) => {
    annotationRequests++;
    // Keep the request pending until the test explicitly releases it.
    await new Promise((resolve) => {
      releaseAnnotations = resolve;
    });
    await route.fulfill({ json: [] });
  });
  let releaseAnnotations;
  await page.clock.install();
  await page.reload();
  await expect.poll(() => progressRequests).toBe(1);
  await expect.poll(() => annotationRequests).toBe(1);
  await expect(page.locator("#playlist-save-error")).toContainText(
    "Escuta guardada",
  );
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(20000);
  expect(progressRequests).toBe(1);
  expect(annotationRequests).toBe(1);
  await page.clock.fastForward(20000);
  await expect.poll(() => progressRequests).toBe(2);
  await expect(page.locator("#playlist-save-error")).toContainText(
    "Escuta guardada",
  );
  await page.clock.fastForward(40000);
  expect(progressRequests).toBe(2);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => progressRequests).toBe(3);
  expect(eventIds.size).toBe(1);
  releaseAnnotations();
});

test("new transcript cards enable story audio and start at the preceding sentence clip end", async ({
  page,
}) => {
  const { base, headers } = await open(page);
  const transcript =
    "First sentence. Second sentence. Third sentence. Fourth sentence.";
  const response = await page.request.post(`${base}/audio-library/upload`, {
    headers,
    multipart: {
      audio: { name: "sequential.wav", mimeType: "audio/wav", buffer: wav(15) },
      title: "Sequential story",
      transcript,
    },
  });
  const story = await response.json();
  // Create out of text order: the nearest preceding sentence determines the start.
  for (const [text, start, end] of [
    ["Third sentence.", 6, 8.25],
    ["Second sentence.", 2, 4.35],
  ]) {
    const offset = transcript.indexOf(text);
    const created = await page.request.post(`${base}/phrases`, {
      headers,
      data: {
        question: text,
        answer: "Tradução.",
        source_audio_id: story.id,
        source_anchor: {
          start: offset,
          end: offset + text.length,
          text,
          version: story.transcript_version,
        },
        source_clip: { start, end },
      },
    });
    expect(created.status()).toBe(201);
  }
  await library(page);
  await page.locator("#playlist-transcript-toggle").click();
  await expect(page.locator(".transcript-card-mark")).toHaveCount(2);
  for (const [text, expected] of [
    ["Fourth sentence.", "8.25"],
    ["First sentence.", "0"],
  ]) {
    const start = transcript.indexOf(text);
    await selectTranscript(page, start, start + text.length);
    await page.locator("#transcript-create-card").click();
    await expect(page.locator("#story-clip-enabled")).toBeChecked();
    await expect(page.locator("#story-clip-pin-start")).toBeEnabled();
    await expect(page.locator("#story-clip-pin-start")).toHaveAttribute(
      "aria-valuenow",
      expected,
    );
    await page.locator("#phrase-dialog").evaluate((dialog) => dialog.close());
  }
});
