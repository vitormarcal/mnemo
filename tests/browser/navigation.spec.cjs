const { test, expect } = require("@playwright/test");
const { randomUUID } = require("node:crypto");

for (const width of [320, 390, 700, 768, 1024]) {
  test(`navigation and main pages remain usable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(
      (profile) => localStorage.setItem("mnemo.learner", profile),
      randomUUID(),
    );
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Navegação principal" });
    await expect(nav.getByRole("link")).toHaveText([
      "Revisar",
      "Playlist",
      "Frases",
      "Estatísticas",
    ]);
    for (const [name, path] of [
      ["Revisar", "/"],
      ["Playlist", "/playlist"],
      ["Frases", "/frases"],
      ["Estatísticas", "/estatisticas"],
    ]) {
      await nav.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(nav.locator('[aria-current="page"]')).toHaveText(name);
      if (path === "/")
        await expect(page.locator("#pending-count")).not.toHaveText("—");
      if (path === "/frases")
        await expect(page.locator("#library-loading")).toBeHidden();
      if (path === "/playlist")
        await expect(page.locator("#playlist-loading")).toBeHidden();
      if (path === "/estatisticas")
        await expect(page.locator("#statistics-loading")).toBeHidden();
      for (const link of await nav.getByRole("link").all()) {
        const box = await link.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }
      if (path === "/frases" && width <= 700) {
        const select = await page.locator("#deck-select").boundingBox();
        expect(select.width).toBeGreaterThan(width - 60);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
      ).toBe(false);
      if (width === 390)
        await page.screenshot({
          path: `/tmp/mnemo-mobile-${name}.png`,
          fullPage: true,
        });
    }
  });
}
