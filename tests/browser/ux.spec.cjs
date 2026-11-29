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
  await expect(page.locator("#phrase-dialog")).toBeHidden();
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
    await expect(page.locator("#phrase-dialog")).toBeHidden();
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
