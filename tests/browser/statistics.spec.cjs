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
  const calendar = page.locator("#statistics-calendar");
  await expect(
    calendar.getByRole("heading", { name: "Calendário", exact: true }),
  ).toBeVisible();
  await expect(calendar.locator('.calendar-day[data-count="1"]')).toHaveCount(
    1,
  );
  await expect(page.locator("#statistics-calendar-summary")).toContainText(
    "1 revisão em 1 dia de estudo",
  );
  const activeDay = calendar.locator('.calendar-day[data-count="1"]');
  await activeDay.click();
  await expect(page.locator("#statistics-calendar-detail")).toContainText(
    ": 1 revisão",
  );
  await activeDay.press("ArrowLeft");
  await expect(page.locator("#statistics-calendar-detail")).toContainText(
    ": 0 revisões",
  );
  await expect(
    calendar.getByRole("button", { name: "Próximo ano" }),
  ).toBeDisabled();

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
  await expect(calendar.locator('.calendar-day[data-count="1"]')).toHaveCount(
    0,
  );
  await expect(page.locator("#statistics-calendar-summary")).toContainText(
    "0 revisões em 0 dias",
  );

  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  expect(errors).toEqual([]);
});

test("calendar navigates years and includes leap days using the Anki study date", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("mnemo.learner", "calendar-dates"),
  );
  await page.route("**/statistics?*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.calendar = {
      today: "2025-01-01",
      reviews: { 0: 2, "-1": 4, "-307": 1 },
    };
    await route.fulfill({ response, json: data });
  });
  await page.goto("/estatisticas");
  const calendar = page.locator("#statistics-calendar");
  await expect(page.locator("#statistics-calendar-year")).toHaveText("2025");
  await expect(calendar.locator(".calendar-day")).toHaveCount(365);
  await expect(calendar.locator('[data-date="2025-01-01"]')).toHaveAttribute(
    "data-count",
    "2",
  );
  await calendar.getByRole("button", { name: "Ano anterior" }).click();
  await expect(page.locator("#statistics-calendar-year")).toHaveText("2024");
  await expect(calendar.locator(".calendar-day")).toHaveCount(366);
  const leapDay = calendar.locator('[data-date="2024-02-29"]');
  await expect(leapDay).toHaveAttribute("data-count", "1");
  await leapDay.click();
  await expect(page.locator("#statistics-calendar-detail")).toHaveText(
    "29 de fevereiro de 2024: 1 revisão",
  );
  await expect(page.locator("#statistics-calendar-summary")).toHaveText(
    "5 revisões em 2 dias de estudo em 2024.",
  );
  await expect(
    calendar.getByRole("button", { name: "Ano anterior" }),
  ).toBeDisabled();
  await calendar.getByRole("button", { name: "Próximo ano" }).click();
  await expect(page.locator("#statistics-calendar-year")).toHaveText("2025");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(calendar).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: "/tmp/mnemo-calendar-mobile.png",
    fullPage: true,
  });
});
