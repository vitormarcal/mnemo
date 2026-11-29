const { test, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");

test("native statistics are separate from the home and filter by deck and period", async ({
  page,
}) => {
  const profile = randomUUID();
  await page.addInitScript(
    (profile) => localStorage.setItem("mnemo.learner", profile),
    profile,
  );
  let statisticsRequests = 0;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("/statistics?")) statisticsRequests++;
  });
  await page.goto("/");
  await expect(page.locator("#pending-count")).not.toHaveText("—");
  expect(statisticsRequests).toBe(0);
  const headers = { "X-Mnemo-Client": "web" };
  const base = `/web-api/learners/${profile}`;
  const first = await (
    await page.request.post(`${base}/phrases`, {
      headers,
      data: { question: "Statistics first", answer: "Primeira" },
    })
  ).json();
  const preview = await (
    await page.request.post(`${base}/cards/${first.card.id}/preview`, {
      headers,
    })
  ).json();
  const reviewed = await page.request.post(
    `${base}/cards/${first.card.id}/reviews`,
    {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: {
        rating: "easy",
        expected_version: 0,
        review_token: preview.review_token,
      },
    },
  );
  expect(reviewed.ok()).toBeTruthy();
  const deck = await (
    await page.request.post(`${base}/decks`, {
      headers,
      data: { name: "Stats child" },
    })
  ).json();
  await page.request.post(`${base}/phrases`, {
    headers,
    data: {
      question: "Statistics second",
      answer: "Segunda",
      deck_id: deck.id,
    },
  });
  await page.getByRole("link", { name: "Estatísticas", exact: true }).click();
  await expect(page).toHaveURL(/\/estatisticas$/);
  await expect(page.locator("#statistics-page")).toBeVisible();
  await expect(page.locator("#statistics-today-count")).toHaveText("1");
  await expect(page.locator("#statistics-today-correct")).toHaveText("100%");
  await expect(
    page.getByRole("heading", { name: "Histórico de revisões", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Retenção das revisões", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#statistics-content")).not.toContainText("NaN");
  await page.screenshot({ path: "/tmp/mnemo-statistics.png", fullPage: true });
  const periodChanged = page.waitForResponse(
    (response) =>
      response.url().includes("/statistics?") &&
      response.url().includes("days=90"),
  );
  await page.locator("#statistics-period").selectOption("90");
  expect((await (await periodChanged).json()).days).toBe(90);
  await expect(page.locator("#statistics-content")).toBeVisible();
  for (const days of ["365", "0"]) {
    const changed = page.waitForResponse(
      (response) =>
        response.url().includes("/statistics?") &&
        new URL(response.url()).searchParams.get("days") === days,
    );
    await page.locator("#statistics-period").selectOption(days);
    expect((await (await changed).json()).days).toBe(Number(days));
    await expect(page.locator("#statistics-content")).toBeVisible();
    await expect(page.locator("#statistics-content")).not.toContainText("NaN");
  }
  await page.locator("#deck-select").selectOption(deck.id);
  await expect(page.locator("#statistics-today-count")).toHaveText("0");
  await expect(page.locator("#statistics-today-correct")).toHaveText("—");
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  expect(errors).toEqual([]);
});
