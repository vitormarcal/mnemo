const { test, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");

const pageErrors = new WeakMap();

test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page) || []).toEqual([]);
});

// Each test gets its own native Anki collection, even when running in parallel.
test.beforeEach(async ({ page }, info) => {
  const errors = [];
  pageErrors.set(page, errors);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(
    (profile) => localStorage.setItem("mnemo.learner", profile),
    info.title.startsWith("native counts")
      ? "counts"
      : info.title.startsWith("library")
        ? "library"
        : randomUUID(),
  );
});

async function open(page) {
  await page.goto("/");
  await expect(page.locator("#phrase-count")).not.toHaveText("—");
}

async function add(page, question = "Hello world!", audio) {
  await page.locator("#add-button").click();
  await page.locator("#phrase-question").fill(question);
  await page.locator("#phrase-answer").fill("Olá mundo!");
  if (audio) await page.locator("#phrase-audio").setInputFiles(audio);
  await page.locator("#save-phrase").click();
  await expect(page.locator("#phrase-dialog")).toBeHidden();
}

async function answer(page, rating) {
  await page.locator("#reveal-button").click();
  const button = page.locator(`[data-rating="${rating}"]`);
  await expect(button).toBeEnabled();
  const saved = page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/reviews$/.test(r.url()),
  );
  await button.click();
  expect((await saved).ok()).toBeTruthy();
  await expect(
    page.locator("#reveal-button:visible, #completion:visible"),
  ).toBeVisible();
}

test("native counts exceed the returned batch and remain correct after answering", async ({
  page,
}) => {
  await open(page);
  await expect(page.locator("#pending-count")).toHaveText("120");
  const response = page.waitForResponse((r) => r.url().endsWith("/queue"));
  await page.locator("#start-button").click();
  expect((await (await response).json()).items).toHaveLength(100);
  await expect(page.locator("#review-position")).toHaveText(
    "Revisão 1 · 120 pendentes",
  );
  await expect(page.locator("#queue-breakdown")).toHaveAttribute(
    "aria-label",
    "120 novas, 0 em aprendizagem, 0 revisões",
  );
  await expect(page.locator("#progress-fill")).toHaveAttribute("max", "120");
  await answer(page, "easy");
  await expect(page.locator("#review-position")).toHaveText(
    "Revisão 2 · 119 pendentes",
  );
  await expect(page.locator("#progress-fill")).toHaveAttribute("value", "1");
});

test("first-field duplicate warning reacts to typing and ignores a late response", async ({
  page,
}) => {
  await open(page);
  await add(page);
  await expect(page.locator("#phrase-count")).toHaveText("1");
  await page.locator("#add-button").click();
  await page.locator("#phrase-question").fill("  HELLO   world! ");
  await expect(page.locator("#phrase-answer")).toHaveValue("");
  await expect(page.locator("#phrase-check")).toHaveText(
    "Essa frase já existe no baralho “Geral”.",
  );
  await expect(page.locator("#phrase-question")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.locator("#save-phrase")).toBeDisabled();
  await page.locator("#phrase-question").fill("Something else");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  let received;
  const pending = new Promise((resolve) => {
    received = resolve;
  });
  await page.route("**/phrases/check", async (route) => {
    if (route.request().postDataJSON().question !== "Hello world!")
      return route.continue();
    const response = await route.fetch();
    received();
    await barrier;
    await route.fulfill({ response }).catch(() => {});
  });
  await page.locator("#phrase-question").fill("Hello world!");
  await pending;
  await page.locator("#phrase-question").fill("A different phrase");
  const checked = page.waitForResponse(
    (r) =>
      r.url().endsWith("/phrases/check") &&
      r.request().postDataJSON().question === "A different phrase",
  );
  release();
  await checked;
  await expect(page.locator("#phrase-check")).toBeHidden();
  await expect(page.locator("#save-phrase")).toBeEnabled();
  await expect(page.locator("#phrase-question")).not.toHaveAttribute(
    "aria-invalid",
    "true",
  );

  let checks = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/phrases/check")) checks++;
  });
  await page.locator("#phrase-question").fill("");
  const typed = page.waitForResponse(
    (response) =>
      response.url().endsWith("/phrases/check") &&
      response.request().postDataJSON().question === "Typing a new phrase",
  );
  await page
    .locator("#phrase-question")
    .pressSequentially("Typing a new phrase", { delay: 10 });
  await typed;
  expect(checks).toBe(1);
});

test("all six cards return after thirty failures and graduate after good answers", async ({
  page,
}) => {
  await open(page);
  await page.locator("#examples-button").click();
  await expect(page.locator("#phrase-count")).toHaveText("6");
  await page.locator("#start-button").click();
  for (let i = 0; i < 30; i++) {
    await answer(page, "again");
    await expect(page.locator("#study")).toBeVisible();
    await expect(page.locator("#review-position")).toContainText(
      `Revisão ${i + 2} ·`,
    );
  }
  for (let i = 0; i < 12; i++) await answer(page, "good");
  await expect(page.locator("#completion-message")).toHaveText(
    "6 frases revisadas.",
  );
  await page.locator("#finish-button").click();
  await expect(page.locator("#pending-count")).toHaveText("0");
});

test("retry after a lost review response keeps the same operation and one revlog", async ({
  page,
}) => {
  await open(page);
  await add(page);
  await page.locator("#start-button").click();
  let first = true;
  const attempts = [];
  await page.route("**/cards/*/reviews", async (route) => {
    attempts.push({
      body: route.request().postDataJSON(),
      key: route.request().headers()["idempotency-key"],
      url: route.request().url(),
    });
    if (first) {
      first = false;
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await page.locator("#reveal-button").click();
  await page.locator('[data-rating="again"]').click();
  await expect(page.locator("#study-error")).toContainText(
    "Clique na mesma avaliação",
  );
  await page.locator('[data-rating="again"]').click();
  await expect(page.locator("#review-position")).toContainText("Revisão 2 ·");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  const history = await page.request.get(attempts[0].url, {
    headers: { "X-Mnemo-Client": "web" },
  });
  expect((await history.json()).items).toHaveLength(1);
});

test("native audio, deck persistence and mobile layout", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.locator("#new-deck-button").click();
  await page.locator("#deck-name").fill("Viagens");
  await page.locator("#save-deck").click();
  await expect(page.locator("#deck-select option:checked")).toHaveText(
    "Viagens",
  );
  const deck = await page.locator("#deck-select").inputValue();
  const audio = Buffer.alloc(844);
  audio.write("RIFF");
  audio.writeUInt32LE(836, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(16000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(800, 40);
  await add(page, "<img src=x onerror=alert(1)> Hello!", {
    name: "voice.wav",
    mimeType: "audio/wav",
    buffer: audio,
  });
  await expect(page.locator(".phrase-question img")).toHaveCount(0);
  await page.locator("#start-button").click();
  const downloaded = page.waitForResponse((r) => r.url().endsWith("/audio"));
  await page.locator("#audio-button").click();
  const response = await downloaded;
  expect(response.headers()["content-type"]).toBe("audio/wav");
  expect(await response.body()).toEqual(audio);
  await page.locator("#back-button").click();
  await page.reload();
  await expect(page.locator("#deck-select")).toHaveValue(deck);
  await expect(page.locator("#phrase-count")).toHaveText("1");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBeFalsy();
});

test("library paginates and periodic statistics refresh preserves the loaded pages", async ({
  page,
}) => {
  await page.clock.install();
  let libraryRequests = 0;
  page.on("request", (request) => {
    if (/\/phrases\?/.test(request.url())) libraryRequests++;
  });
  await open(page);
  await expect(page.locator(".phrase-row")).toHaveCount(50);
  await expect(page.locator("#load-more")).toBeVisible();
  await page.locator("#load-more").click();
  await expect(page.locator(".phrase-row")).toHaveCount(100);
  await page.locator("#load-more").click();
  await expect(page.locator(".phrase-row")).toHaveCount(120);
  await expect(page.locator("#load-more")).toBeHidden();
  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith("/dashboard"),
  );
  await page.clock.fastForward(30_000);
  await refreshed;
  await expect(page.locator(".phrase-row")).toHaveCount(120);
  expect(libraryRequests).toBe(3);
});
