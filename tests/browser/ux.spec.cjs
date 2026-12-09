const { test, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");

test("clean review home, separate library and optional explanation", async ({
  page,
}) => {
  await page.addInitScript(
    (profile) => localStorage.setItem("mnemo.learner", profile),
    randomUUID(),
  );
  const libraryRequests = [];
  page.on("request", (request) => {
    if (/\/phrases\?/.test(request.url())) libraryRequests.push(request.url());
  });
  await page.goto("/");
  await expect(page.locator("#pending-count")).not.toHaveText("—");
  await expect(page.locator("#library-page")).toBeHidden();
  expect(libraryRequests).toHaveLength(0);
  await page.screenshot({ path: "/tmp/mnemo-clean-home.png", fullPage: true });
  await page.getByRole("link", { name: "Frases", exact: true }).click();
  await expect(page).toHaveURL(/\/frases$/);
  await expect(page.locator("#library-page")).toBeVisible();
  await page.locator("#add-button").click();
  await page
    .locator("#phrase-question")
    .fill("In the Far East there was a Great King");
  await page
    .locator("#phrase-answer")
    .fill("No Extremo Oriente havia um Grande Rei");
  const explanation =
    "Far = longe, distante\nEast = leste\nFar East = Extremo Oriente\n<img src=x onerror=alert(1)>";
  await page.locator("#phrase-explanation").fill(explanation);
  const saved = page.waitForResponse((r) =>
    r.url().endsWith("/phrases/upload"),
  );
  await page.locator("#save-phrase").click();
  const note = (await (await saved).json()).note;
  expect(note.content.explanation).toBe(explanation);
  await expect(page.locator("#phrase-question")).toHaveValue("");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  await page
    .locator("#phrase-dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await expect(page.locator("#edit-explanation")).toHaveValue(explanation);
  await page
    .locator("#edit-explanation")
    .fill("Far = longe, distante\nEast = leste\nFar East = Extremo Oriente");
  await page.locator("#save-edit").click();
  await expect(page.locator("#edit-dialog")).toBeHidden();
  await page.screenshot({
    path: "/tmp/mnemo-clean-library.png",
    fullPage: true,
  });
  await page.getByRole("link", { name: "Revisar", exact: true }).click();
  await page.locator("#start-button").click();
  await expect(page.locator("#explanation")).toBeHidden();
  await expect(
    page.locator(".study-label, #recall-hint, .keyboard-help"),
  ).toHaveCount(0);
  await page.locator("#reveal-button").click();
  await expect(page.locator("#answer")).toHaveText(
    "No Extremo Oriente havia um Grande Rei",
  );
  await expect(page.locator("#explanation")).toBeVisible();
  await expect(page.locator("#explanation")).toContainText(
    "Far East = Extremo Oriente",
  );
  await expect(page.locator("#explanation img")).toHaveCount(0);
  await page.screenshot({
    path: "/tmp/mnemo-clean-review.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
});

test("completion summarizes this session and keeps focus mode", async ({
  page,
}) => {
  await page.addInitScript((profile) => {
    localStorage.setItem("mnemo.learner", profile);
    window.sessionTestTime = 0;
    Object.defineProperty(performance, "now", {
      value: () => window.sessionTestTime,
    });
  }, randomUUID());
  await page.goto("/");
  for (const text of ["First completion card", "Second completion card"]) {
    await page.locator("#add-button").click();
    await page.locator("#phrase-question").fill(text);
    await page.locator("#phrase-answer").fill("Tradução");
    await page.locator("#save-phrase").click();
    await expect(page.locator("#phrase-question")).toHaveValue("");
    await expect(page.locator("#save-phrase")).toBeEnabled();
    await page
      .locator("#phrase-dialog")
      .getByRole("button", { name: "Cancelar", exact: true })
      .click();
  }
  await page.locator("#start-button").click();
  await page.locator("#focus-button").click();
  async function rate(rating) {
    await page.locator("#reveal-button").click();
    const button = page.locator(`[data-rating="${rating}"]`);
    await expect(button).toBeEnabled();
    await button.click();
    await page.waitForFunction(
      () =>
        !document.querySelector("#reveal-button").hidden ||
        !document.querySelector("#completion").hidden,
    );
  }
  await rate("again");
  await page.evaluate(() => (window.sessionTestTime = 30000));
  for (let i = 0; i < 4 && (await page.locator("#study").isVisible()); i++)
    await rate("easy");
  await expect(page.locator("#completion")).toBeVisible();
  await expect(page.locator("#completion-message")).toHaveText(
    "Você revisou 2 frases em 30 segundos (15s/frase)",
  );
  await expect(page.locator("#completion-new-rate")).toHaveText("50%");
  await expect(page.locator("#completion-rate")).toHaveText("67%");
  await expect(page.locator("body")).toHaveClass(/focus/);
  await expect(page.locator("#completion-focus-button")).toHaveText(
    "Sair do modo foco",
  );
  await page.screenshot({
    path: "/tmp/mnemo-clean-completion.png",
    fullPage: true,
  });
  await page.locator("#completion .undo-review").click();
  await expect(page.locator("#study")).toBeVisible();
  await rate("easy");
  await expect(page.locator("#completion-rate")).toHaveText("67%");
  await page.locator("#finish-button").click();
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect(page.locator("body")).not.toHaveClass(/focus/);
});

test("adding consecutive phrases clears content and keeps the form and preferences", async ({
  page,
}) => {
  await page.addInitScript(
    (profile) => localStorage.setItem("mnemo.learner", profile),
    randomUUID(),
  );
  await page.goto("/frases");
  await page.locator("#new-deck-button").click();
  await page.locator("#deck-name").fill("Batch deck");
  await page.locator("#save-deck").click();
  await expect(page.locator("#deck-dialog")).toBeHidden();
  await page.locator("#add-button").click();
  const otherDeck = await page
    .locator("#phrase-deck option")
    .evaluateAll(
      (options) =>
        options.find((option) => option.textContent === "Geral").value,
    );
  await page.locator("#phrase-deck").selectOption(otherDeck);
  await expect(page.locator("#phrase-voice option")).toHaveCount(3);
  await page.locator("#phrase-voice").selectOption("en-GB-SoniaNeural");
  await page.locator("#phrase-rate").selectOption("-15");
  await page.locator("#generate-audio").uncheck();
  await page.locator("#phrase-question").fill("Batch one");
  await page.locator("#phrase-answer").fill("Primeira");
  await page.locator("#phrase-explanation").fill("Explicação anterior");
  await page
    .locator("#phrase-audio")
    .setInputFiles("tests/fixtures/speech.mp3");
  let saved = page.waitForResponse((response) =>
    response.url().endsWith("/phrases/upload"),
  );
  await page.locator("#save-phrase").click();
  const first = await (await saved).json();
  await expect(page.locator("#form-success")).toHaveText("Frase adicionada.");
  await expect(page.locator("#phrase-dialog")).toBeVisible();
  for (const id of [
    "phrase-question",
    "phrase-answer",
    "phrase-explanation",
    "phrase-audio",
  ])
    await expect(page.locator(`#${id}`)).toHaveValue("");
  await expect(page.locator("#phrase-question")).toBeFocused();
  await expect(page.locator("#phrase-deck")).toHaveValue(otherDeck);
  await expect(page.locator("#phrase-voice")).toHaveValue("en-GB-SoniaNeural");
  await expect(page.locator("#phrase-rate")).toHaveValue("-15");
  await expect(page.locator("#generate-audio")).not.toBeChecked();
  await expect(page.locator("#generate-audio")).toBeEnabled();
  await expect(page.locator("#audio-preview")).toBeHidden();
  await page.locator("#phrase-question").fill("Batch two");
  await page.locator("#phrase-answer").fill("Segunda");
  saved = page.waitForResponse((response) =>
    response.url().endsWith("/phrases/upload"),
  );
  await page.locator("#save-phrase").click();
  const second = await (await saved).json();
  await expect(page.locator("#phrase-question")).toHaveValue("");
  await expect(page.locator("#save-phrase")).toBeEnabled();
  expect(first.note.id).not.toBe(second.note.id);
  expect(second.note.content.explanation).toBe("");
  expect(second.note.content.audio_url).toBeNull();
  expect(second.card.deck_id).toBe(otherDeck);
  await expect(page.locator("#phrase-dialog")).toBeVisible();
});

test("optional reverse cards share content but review independently without revealing the answer", async ({
  page,
}) => {
  const profile = randomUUID();
  await page.addInitScript(
    (profile) => localStorage.setItem("mnemo.learner", profile),
    profile,
  );
  const base = `/web-api/learners/${profile}`,
    headers = { "X-Mnemo-Client": "web" };
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/frases");
  await expect(page.locator("#phrase-count")).toHaveText("0");
  await page.locator("#add-button").click();
  await expect(page.locator("#phrase-reverse")).not.toBeChecked();
  await page.locator("#phrase-question").fill("Good morning.");
  await page.locator("#phrase-answer").fill("Bom dia.");
  await page.locator("#phrase-explanation").fill("A morning greeting.");
  await page.locator("#phrase-reverse").check();
  await page.locator("#generate-audio").uncheck();
  const saved = page.waitForResponse((r) =>
    r.url().endsWith("/phrases/upload"),
  );
  await page.locator("#save-phrase").click();
  const created = await (await saved).json();
  expect(created.note.reverse_enabled).toBe(true);
  await expect(page.locator("#form-success")).toContainText(
    "2 cards adicionados",
  );
  await page
    .locator("#phrase-dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await expect(page.locator(".phrase-row")).toHaveCount(2);
  await expect(page.locator("#phrase-count")).toHaveText("1");
  await expect(page.locator("#card-count")).toHaveText("2");
  await expect(page.locator("#word-count")).toHaveText("2");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(page.locator(".reverse-badge")).toHaveCount(1);
  const items = await page.request
    .get(`${base}/phrases`, { headers })
    .then((r) => r.json())
    .then((data) => data.items);
  const forward = items.find((item) => !item.card.reverse),
    reverse = items.find((item) => item.card.reverse);
  expect(forward.note.id).toBe(reverse.note.id);
  expect(await page.locator(".phrase-question").allTextContents()).toEqual(
    expect.arrayContaining(["Good morning.", "Bom dia."]),
  );
  await page.request.patch(`${base}/cards/${forward.card.id}/suspension`, {
    headers,
    data: { suspended: true },
  });
  await page.goto("/");
  await page.locator("#start-button").click();
  await expect(page.locator("#study-direction")).toBeVisible();
  await expect(page.locator("#question")).toBeVisible();
  await expect(page.locator("#question")).toHaveText("Bom dia.");
  await expect(page.locator("#question-mask")).toBeHidden();
  await expect(page.locator("#answer")).toBeHidden();
  await expect(page.locator("#explanation")).toBeHidden();
  await expect(page.locator("#audio-button")).toBeDisabled();
  await expect(page.locator("#listen-mode")).toBeDisabled();
  await page.locator("#reveal-button").click();
  await expect(page.locator("#answer")).toHaveText("Good morning.");
  await expect(page.locator("#explanation")).toHaveText("A morning greeting.");
  await expect(page.locator("#audio-button")).toBeEnabled();
  await page.locator('[data-rating="easy"]').click();
  await expect(page.locator("#completion")).toBeVisible();
  const reviewed = await page.request
    .get(`${base}/cards/${reverse.card.id}`, { headers })
    .then((r) => r.json());
  const untouched = await page.request
    .get(`${base}/cards/${forward.card.id}`, { headers })
    .then((r) => r.json());
  expect(reviewed.version).toBe(1);
  expect(untouched.version).toBe(0);
  await page.goto("/frases");
  await page
    .locator(".phrase-row")
    .filter({ hasText: "Reverso" })
    .getByRole("button", { name: "Editar", exact: true })
    .click();
  await expect(page.locator("#edit-reverse")).toBeVisible();
  await expect(page.locator("#edit-question")).toHaveValue("Good morning.");
  await page.locator("#edit-question").fill("Good evening.");
  await page.locator("#edit-answer").fill("Boa noite.");
  await page.locator("#save-edit").click();
  await expect(page.locator("#edit-dialog")).toBeHidden();
  await expect(
    page.locator(".phrase-question").filter({ hasText: "Good evening." }),
  ).toHaveCount(1);
  await expect(
    page.locator(".phrase-question").filter({ hasText: "Boa noite." }),
  ).toHaveCount(1);
  expect(errors).toEqual([]);
});
