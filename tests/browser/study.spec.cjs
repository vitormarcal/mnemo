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
  await page.goto("/frases");
  await expect(page.locator("#phrase-count")).not.toHaveText("—");
}

async function add(page, question = "Hello world!", audio) {
  await page.locator("#add-button").click();
  await page.locator("#phrase-question").fill(question);
  await page.locator("#phrase-answer").fill("Olá mundo!");
  if (audio) await page.locator("#phrase-audio").setInputFiles(audio);
  await page.locator("#save-phrase").click();
  await expect(page.locator("#phrase-question")).toHaveValue("");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  await page
    .locator("#phrase-dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
}

async function start(page) {
  if (new URL(page.url()).pathname !== "/") {
    await page.getByRole("link", { name: "Revisar", exact: true }).click();
    await expect(page.locator("#pending-count")).not.toHaveText("—");
  }
  await page.locator("#start-button").click();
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

test("review automatically plays each card and supports replay", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.audioPlays = [];
    window.audioPauses = 0;
    HTMLMediaElement.prototype.play = function () {
      window.audioPlays.push(this.src);
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {
      window.audioPauses++;
    };
  });
  await open(page);
  await add(page, "First audio");
  await add(page, "Second audio");
  await start(page);
  await expect
    .poll(() => page.evaluate(() => window.audioPlays.length))
    .toBe(1);
  await page.locator("#audio-button").click();
  await expect
    .poll(() => page.evaluate(() => window.audioPlays.length))
    .toBe(2);
  await answer(page, "easy");
  await expect
    .poll(() => page.evaluate(() => window.audioPlays.length))
    .toBe(3);
  const sources = await page.evaluate(() => window.audioPlays);
  expect(sources[0]).toBe(sources[1]);
  expect(sources[2]).not.toBe(sources[0]);
  await page.locator("#reveal-button").click();
  expect(await page.evaluate(() => window.audioPlays.length)).toBe(3);
  const pauses = await page.evaluate(() => window.audioPauses);
  await page.locator("#back-button").click();
  expect(await page.evaluate(() => window.audioPauses)).toBeGreaterThan(pauses);
});

test("native counts exceed the returned batch and remain correct after answering", async ({
  page,
}) => {
  await open(page);
  await expect(page.locator("#pending-count")).toHaveText("120");
  const response = page.waitForResponse((r) => r.url().endsWith("/queue"));
  await start(page);
  expect((await (await response).json()).items).toHaveLength(100);
  await expect(page.locator("#review-position")).toHaveText("1 / 120");
  await expect(page.locator("#queue-breakdown")).toHaveAttribute(
    "aria-label",
    "120 novas, 0 em aprendizagem, 0 revisões",
  );
  await expect(page.locator("#progress-fill")).toHaveAttribute("max", "120");
  await answer(page, "easy");
  await expect(page.locator("#review-position")).toHaveText("2 / 120");
  await expect(page.locator("#progress-fill")).toHaveAttribute("value", "1");
});

test("first-field duplicate warning reacts to typing and ignores a late response", async ({
  page,
}) => {
  await open(page);
  await add(page);
  await expect(page.locator("#phrase-count")).toHaveText("1");
  await page.locator("#add-button").click();
  await page.locator("#phrase-question").fill(" Hello world! ");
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
  await start(page);
  for (let i = 0; i < 30; i++) {
    await answer(page, "again");
    await expect(page.locator("#study")).toBeVisible();
    await expect(page.locator("#review-position")).toContainText(`${i + 2} /`);
  }
  for (let i = 0; i < 24 && (await page.locator("#study").isVisible()); i++)
    await answer(page, "good");
  await expect(page.locator("#completion-message")).toContainText(
    "Você revisou 6 frases",
  );
  await page.locator("#finish-button").click();
  await expect(page.locator("#pending-count")).toHaveText("0");
});

test("retry after a lost review response keeps the same operation and one revlog", async ({
  page,
}) => {
  await open(page);
  await add(page);
  await start(page);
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
  await expect(page.locator("#review-position")).toContainText("2 /");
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
  const downloaded = page.waitForResponse((r) => r.url().endsWith("/audio"));
  await start(page);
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

test("speech defaults, preview, automatic media and regeneration preserve the review history", async ({
  page,
}) => {
  await open(page);
  await page.locator("#voice-settings-button").click();
  await expect(page.locator("#speech-voice option")).toHaveCount(3);
  await page.locator("#speech-voice").selectOption("en-GB-SoniaNeural");
  await page.locator("#speech-rate").selectOption("-15");
  await page.locator("#speech-preview-button").click();
  await expect(page.locator("#speech-preview")).toBeVisible();
  await expect
    .poll(() =>
      page.locator("#speech-preview").evaluate((audio) => audio.duration || 0),
    )
    .toBeGreaterThan(0);
  await page.locator("#speech-save").click();
  await expect(page.locator("#speech-dialog")).toBeHidden();
  await page.locator("#add-button").click();
  await expect(page.locator("#phrase-voice")).toHaveValue("en-GB-SoniaNeural");
  await expect(page.locator("#phrase-rate")).toHaveValue("-15");
  await page.locator("#phrase-question").fill("A phrase with a natural voice.");
  await page.locator("#phrase-answer").fill("Uma frase com voz natural.");
  await page.locator("#phrase-voice").selectOption("en-US-AndrewNeural");
  await page.locator("#preview-voice").click();
  await expect(page.locator("#tts-editor-preview")).toBeVisible();
  const created = page.waitForResponse((response) =>
    response.url().endsWith("/phrases/upload"),
  );
  await page.locator("#save-phrase").click();
  const phrase = await (await created).json();
  await expect(page.locator("#phrase-question")).toHaveValue("");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  await page
    .locator("#phrase-dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  const audioPath = phrase.note.content.audio_url.replace("/v1/", "/web-api/");
  const cardPath = audioPath.replace(
    /\/notes\/\d+\/audio$/,
    `/cards/${phrase.card.id}`,
  );
  const headers = { "X-Mnemo-Client": "web" };
  const original = await (
    await page.request.get(audioPath, { headers })
  ).body();
  await start(page);
  await answer(page, "again");
  await page.locator("#back-button").click();
  await page.getByRole("link", { name: "Frases", exact: true }).click();
  const before = await (await page.request.get(cardPath, { headers })).json();
  expect(before.version).toBe(1);
  await page.locator("#voice-settings-button").click();
  await page.locator("#speech-voice").selectOption("en-US-AvaNeural");
  await page.locator("#speech-rate").selectOption("0");
  await page.locator("#speech-save").click();
  await expect(page.locator("#speech-dialog")).toBeHidden();
  expect(await (await page.request.get(audioPath, { headers })).body()).toEqual(
    original,
  );
  await page.getByRole("button", { name: "Trocar áudio", exact: true }).click();
  await page.locator("#speech-voice").selectOption("en-GB-SoniaNeural");
  await page.locator("#speech-save").click();
  await expect(page.locator("#speech-dialog")).toBeHidden();
  expect(
    await (await page.request.get(audioPath, { headers })).body(),
  ).not.toEqual(original);
  expect(await (await page.request.get(cardPath, { headers })).json()).toEqual(
    before,
  );
  await page.reload();
  await page.locator("#voice-settings-button").click();
  await expect(page.locator("#speech-voice")).toHaveValue("en-US-AvaNeural");
  await expect(page.locator("#speech-rate")).toHaveValue("0");
});

test("speech failure preserves the form and manual uploads override generation", async ({
  page,
}) => {
  await open(page);
  await page.locator("#add-button").click();
  await page.locator("#phrase-question").fill("Speech unavailable example");
  await page.locator("#phrase-answer").fill("Resposta preservada");
  await page.locator("#save-phrase").click();
  await expect(page.locator("#form-error")).toContainText(
    "Não foi possível gerar áudio",
  );
  await expect(page.locator("#phrase-question")).toHaveValue(
    "Speech unavailable example",
  );
  await expect(page.locator("#phrase-answer")).toHaveValue(
    "Resposta preservada",
  );
  await page.locator("#generate-audio").uncheck();
  await page.locator("#save-phrase").click();
  await expect(page.locator("#phrase-question")).toHaveValue("");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  await page
    .locator("#phrase-dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await expect(page.locator("#phrase-count")).toHaveText("1");
  await page.locator("#add-button").click();
  await page.locator("#generate-audio").check();
  await page
    .locator("#phrase-question")
    .fill("Speech unavailable uploaded example");
  await page.locator("#phrase-answer").fill("Áudio anexado");
  await page
    .locator("#phrase-audio")
    .setInputFiles("tests/fixtures/speech.mp3");
  await expect(page.locator("#speech-editor-controls")).toBeHidden();
  await expect(page.locator("#generate-audio")).toBeDisabled();
  await page.locator("#save-phrase").click();
  await expect(page.locator("#phrase-question")).toHaveValue("");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  await page
    .locator("#phrase-dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await expect(page.locator("#phrase-count")).toHaveText("2");
});

test("voice catalog still populates if the user types while it is loading", async ({
  page,
}) => {
  await open(page);
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/speech/voices", async (route) => {
    const response = await route.fetch();
    await barrier;
    await route.fulfill({ response });
  });
  await page.locator("#add-button").click();
  await page.locator("#phrase-question").fill("Typing while voices load");
  release();
  await expect(page.locator("#phrase-voice option")).toHaveCount(3);
  await page.locator("#phrase-voice").selectOption("en-GB-SoniaNeural");
  await expect(page.locator("#phrase-voice")).toHaveValue("en-GB-SoniaNeural");
});

test("edit, suspend, resume and delete phrases from the library", async ({
  page,
}) => {
  await open(page);
  await add(page);
  const row = page.locator(".phrase-row").first();
  await row.getByRole("button", { name: "Editar", exact: true }).click();
  await page.locator("#edit-question").fill("Goodbye world!");
  await page.locator("#edit-answer").fill("Adeus mundo!");
  await page.locator("#save-edit").click();
  await expect(page.locator("#edit-dialog")).toBeHidden();
  await expect(row.locator(".phrase-question")).toHaveText("Goodbye world!");
  await expect(
    row.getByRole("button", { name: "Gerar áudio", exact: true }),
  ).toBeVisible();
  await row.getByRole("button", { name: "Suspender", exact: true }).click();
  await expect(row.locator(".phrase-state")).toHaveText("Suspensa");
  await expect(page.locator("#pending-count")).toHaveText("0");
  await row.getByRole("button", { name: "Retomar", exact: true }).click();
  await expect(page.locator("#pending-count")).toHaveText("1");
  await row.getByRole("button", { name: "Editar", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#delete-phrase").click();
  await expect(page.locator("#edit-dialog")).toBeHidden();
  await expect(page.locator("#phrase-count")).toHaveText("0");
});

test("undo from completion survives a lost response and produces a fresh review", async ({
  page,
}) => {
  await open(page);
  await add(page);
  await start(page);
  await answer(page, "easy");
  await expect(page.locator("#completion")).toBeVisible();
  let lose = true;
  const keys = [];
  await page.route("**/reviews/undo", async (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    const response = await route.fetch();
    if (lose) {
      lose = false;
      await route.abort("failed");
    } else await route.fulfill({ response });
  });
  const undo = page.locator("#completion .undo-review");
  await undo.click();
  await expect(undo).toHaveText("Tentar desfazer novamente");
  await undo.click();
  await expect(page.locator("#study")).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  await expect(page.locator("#review-position")).toHaveText("1 / 1");
  await answer(page, "easy");
  await expect(page.locator("#completion-message")).toContainText(
    "Você revisou 1 frase",
  );
});

test("backup restore and Anki package roundtrip through the data dialog", async ({
  page,
}) => {
  await open(page);
  await add(page, "Saved phrase");
  await page.locator("#manage-button").click();
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  await page.locator("#create-backup").click();
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  const newest = page.locator(".backup-row").first();
  const downloading = page.waitForEvent("download");
  await newest.getByRole("button", { name: "Baixar", exact: true }).click();
  expect((await downloading).suggestedFilename()).toMatch(/\.tar\.gz$/);
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  const exporting = page.waitForEvent("download");
  await page.locator("#export-collection").click();
  const packagePath = await (await exporting).path();
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  await page.locator('[data-close="manage-dialog"]').click();
  await add(page, "Later phrase");
  await expect(page.locator("#phrase-count")).toHaveText("2");
  await page.locator("#manage-button").click();
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  page.once("dialog", (dialog) => dialog.accept());
  await newest.getByRole("button", { name: "Restaurar", exact: true }).click();
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  await expect(page.locator("#phrase-count")).toHaveText("1");
  await page.locator("#import-package").setInputFiles(packagePath);
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#import-collection").click();
  await expect(page.locator("#manage-message")).toHaveText("Concluído.");
  await expect(page.locator("#phrase-count")).toHaveText("1");
  await expect(page.locator("#manage-error")).toBeHidden();
});

test("a pending undo blocks subsequent answers until its result is recovered", async ({
  page,
}) => {
  await open(page);
  await add(page, "First phrase");
  await add(page, "Second phrase");
  await start(page);
  await answer(page, "easy");
  let first = true;
  await page.route("**/reviews/undo", async (route) => {
    const response = await route.fetch();
    if (first) {
      first = false;
      await route.abort("failed");
    } else await route.fulfill({ response });
  });
  const undo = page.locator("#study .undo-review");
  await undo.click();
  await expect(undo).toHaveText("Tentar desfazer novamente");
  await page.locator("#reveal-button").click();
  await expect(page.locator('[data-rating="easy"]')).toBeDisabled();
  await undo.click();
  await expect(page.locator("#review-position")).toHaveText("1 / 2");
  await answer(page, "easy");
  await expect(page.locator("#review-position")).toHaveText("2 / 2");
});

test("delete a deck requires confirmation and resets the persisted selection", async ({
  page,
}) => {
  await open(page);
  await expect(page.locator("#delete-deck-button")).toBeDisabled();
  await page.locator("#new-deck-button").click();
  await page.locator("#deck-name").fill("Remove me");
  await page.locator("#save-deck").click();
  await expect(page.locator("#deck-dialog")).toBeHidden();
  const deckId = await page.locator("#deck-select").inputValue();
  await add(page, "Phrase to remove");
  await expect(page.locator("#phrase-count")).toHaveText("1");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.locator("#delete-deck-button").click();
  await expect(page.locator("#deck-select")).toHaveValue(deckId);
  await expect(page.locator("#phrase-count")).toHaveText("1");
  const deleted = page.waitForResponse(
    (r) =>
      r.request().method() === "DELETE" && r.url().endsWith(`/decks/${deckId}`),
  );
  page.once("dialog", (dialog) => {
    expect(dialog.message()).toContain("sub-baralhos");
    return dialog.accept();
  });
  await page.locator("#delete-deck-button").click();
  expect((await deleted).ok()).toBeTruthy();
  await expect(page.locator("#deck-select")).toHaveValue("");
  await expect(page.locator("#phrase-count")).toHaveText("0");
  await expect(
    page.locator(`#deck-select option[value="${deckId}"]`),
  ).toHaveCount(0);
  await expect(page.locator("#delete-deck-button")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#deck-select")).toHaveValue("");
});
