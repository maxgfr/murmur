import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

async function ask(page: Page, question: string) {
  const widget = page.locator("murmur-chat");
  if (await widget.locator(".launcher").isVisible()) await widget.locator(".launcher").click();
  const input = widget.getByRole("textbox");
  await input.fill(question);
  await input.press("Enter");
  return widget;
}

test.describe("on a host page, without an index", () => {
  test("reads the page, speaks its language and cites its heading", async ({ page }) => {
    await page.goto("/page.html");
    await expect(page.locator("murmur-chat .launcher")).toHaveText("Poser une question");
    const widget = await ask(page, "Quels sont les horaires ?");
    await expect(widget.getByRole("dialog", { name: "Demandez au site" })).toBeVisible();
    const source = widget.locator("ol.sources a").first();
    await expect(source).toContainText("Horaires");
    await expect(source).toHaveAttribute("href", /#horaires$/);
  });

  test("copies an answer with the full address of its sources", async ({ page, context }) => {
    // Stands in for the clipboard: the real one belongs to whoever runs the tests.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copied = text;
          },
        },
      });
    });
    await page.goto("/page.html");
    const widget = await ask(page, "Quels sont les horaires ?");
    await widget.getByRole("button", { name: "Copier" }).click();
    await expect(widget.getByRole("button", { name: "Copié" })).toBeVisible();
    const copied = await page.evaluate(() => document.documentElement.dataset.copied);
    expect(copied).toMatch(/\n\nSources\n\[1\] .+: http:\/\/[^\n]+\/page\.html#horaires/);
  });

  test("keeps the conversation and the open panel across a reload", async ({ page }) => {
    await page.goto("/page.html");
    const widget = await ask(page, "Commandes de gâteaux ?");
    await expect(widget.getByRole("log")).toContainText("one script tag");
    await page.reload();
    await expect(page.locator("murmur-chat").getByRole("log")).toContainText(
      "Commandes de gâteaux ?",
    );
    await expect(page.locator("murmur-chat").getByRole("dialog")).toBeVisible();
  });

  test("Escape closes the panel and gives focus back to the bubble", async ({ page }) => {
    await page.goto("/page.html");
    await page.locator("murmur-chat .launcher").click();
    await expect(page.locator("murmur-chat").getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("murmur-chat").getByRole("dialog")).toBeHidden();
    await expect(page.locator("murmur-chat .launcher")).toBeFocused();
  });

  test("a refused key shows the reason and a retry", async ({ page }) => {
    await page.goto("/page.html?model=fail-401");
    const widget = await ask(page, "Horaires ?");
    const alert = widget.getByRole("alert");
    await expect(alert).toContainText("clé");
    await expect(alert.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });

  test("Stop ends a streaming answer and the widget stays usable", async ({ page }) => {
    await page.goto("/page.html?model=slow");
    const widget = await ask(page, "Horaires ?");
    const stop = widget.getByRole("button", { name: "Arrêter" });
    await expect(stop).toBeVisible();
    await expect(widget.getByRole("log")).toContainText("From");
    await stop.click();
    await expect(widget.getByRole("button", { name: "Envoyer" })).toBeVisible();
    await expect(widget.getByRole("alert")).toHaveCount(0);
    const text = await widget.locator(".msg.bot").last().textContent();
    expect(text).not.toContain("never sits in the page");
  });

  test("a reload in the middle of an answer keeps its words and offers to ask again", async ({
    page,
  }) => {
    await page.goto("/page.html?model=slow");
    await ask(page, "Horaires ?");
    await expect(page.locator("murmur-chat").getByRole("log")).toContainText("From this");
    await page.reload();
    const log = page.locator("murmur-chat").getByRole("log");
    await expect(log).toContainText("From this");
    await expect(log).toContainText("Cette réponse a été interrompue.");
    await log.getByRole("button", { name: "Réessayer" }).click();
    await expect(log.locator(".msg.user")).toHaveCount(1);
    await expect(log).toContainText("one script tag");
  });

  test("a question typed while one is being sent stays in the field", async ({ page }) => {
    await page.goto("/page.html");
    const widget = page.locator("murmur-chat");
    await widget.locator(".launcher").click();
    await widget.getByRole("textbox").evaluate((input) => {
      const field = input as HTMLTextAreaElement;
      field.value = "Horaires ?";
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      field.value = "Et le lundi ?";
    });
    await expect(widget.getByRole("log")).toContainText("one script tag");
    await expect(widget.locator(".msg.user")).toHaveText("Horaires ?");
    await expect(widget.getByRole("textbox")).toHaveValue("Et le lundi ?");
  });

  test("trying again costs neither the cut answer nor the question being typed", async ({
    page,
  }) => {
    await page.goto("/page.html?model=slow");
    const widget = await ask(page, "Horaires ?");
    const log = widget.getByRole("log");
    await expect(log).toContainText("From this");
    await widget.getByRole("button", { name: "Arrêter" }).click();
    await widget.getByRole("textbox").fill("Et le lundi ?");

    await page.route("**/mock/v1/**", (route) => route.abort());
    await log.getByRole("button", { name: "Réessayer" }).click();
    await expect(log.getByRole("alert")).toBeVisible({ timeout: 15000 });
    await expect(log).toContainText("From this");
    await expect(widget.getByRole("textbox")).toHaveValue("Et le lundi ?");

    await page.unroute("**/mock/v1/**");
    await log.getByRole("button", { name: "Réessayer" }).click();
    await expect(log).toContainText("one script tag", { timeout: 15000 });
    await expect(log.getByRole("alert")).toHaveCount(0);
    await expect(log.locator(".msg.user")).toHaveCount(1);
    await expect(widget.getByRole("textbox")).toHaveValue("Et le lundi ?");
  });

  test("two quick presses of Enter are one question", async ({ page }) => {
    await page.goto("/page.html");
    const widget = page.locator("murmur-chat");
    await widget.locator(".launcher").click();
    await widget.getByRole("textbox").fill("Horaires ?");
    await widget.getByRole("textbox").evaluate((input) => {
      for (let i = 0; i < 2; i++)
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect(widget.getByRole("log")).toContainText("one script tag");
    await expect(widget.locator(".msg.user")).toHaveCount(1);
  });

  test("a new conversation can be undone", async ({ page }) => {
    await page.goto("/page.html");
    const widget = await ask(page, "Horaires ?");
    await expect(widget.getByRole("log")).toContainText("one script tag");
    await widget.getByRole("button", { name: "Nouvelle conversation" }).click();
    await expect(widget.locator(".msg.user")).toHaveCount(0);
    await widget.getByRole("button", { name: "Annuler" }).click();
    await expect(widget.locator(".msg.user")).toHaveText("Horaires ?");
  });

  test("a second press on New conversation leaves the way back", async ({ page }) => {
    await page.goto("/page.html");
    const widget = await ask(page, "Horaires ?");
    await expect(widget.getByRole("log")).toContainText("one script tag");
    await widget.getByRole("button", { name: "Nouvelle conversation" }).dblclick();
    await expect(widget.locator(".msg.user")).toHaveCount(0);
    await widget.getByRole("button", { name: "Annuler" }).click();
    await expect(widget.locator(".msg.user")).toHaveText("Horaires ?");
  });

  test("two sections that share an address are two sources", async ({ page }) => {
    // The headings of many sites have no id: their sections share the one of the content.
    await page.route("**/page.html", async (route) => {
      const response = await route.fetch();
      const html = (await response.text())
        .replace(/<h2 id="\w+">/g, "<h2>")
        .replace("<main>", '<main id="content">');
      await route.fulfill({ response, body: html });
    });
    await page.goto("/page.html");
    const widget = await ask(page, "Horaires et commandes ?");
    const sources = widget.locator("ol.sources li");
    await expect(sources).toHaveCount(2);
    const names = (await sources.allTextContents()).join(" ");
    expect(names).toContain("Horaires");
    expect(names).toContain("Commandes");
    await expect(widget.locator("ol.sources a").first()).toHaveAttribute("href", /#content$/);
  });

  test("sources are numbered in the order the answer cites them", async ({ page }) => {
    await page.goto("/page.html?model=late");
    const widget = await ask(page, "Horaires et commandes ?");
    const answer = widget.locator(".msg.bot").last();
    await expect(answer.locator("ol.sources li")).toHaveCount(2);
    expect(await answer.locator("p a.cite").allTextContents()).toEqual(["1", "2", "1"]);
    expect(await answer.locator("ol.sources .cite").allTextContents()).toEqual(["1", "2"]);
  });

  test("never shows a source number the list does not carry", async ({ page }) => {
    await page.goto("/page.html?model=stray");
    const widget = await ask(page, "Horaires et commandes ?");
    const answer = widget.locator(".msg.bot").last();
    await expect(answer.locator("ol.sources li")).toHaveCount(1);
    expect(await answer.locator("p a.cite").allTextContents()).toEqual(["1"]);
    expect(await answer.locator("p").first().textContent()).not.toContain("[");
  });

  test("fills the screen on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/page.html");
    await page.locator("murmur-chat .launcher").click();
    const box = await page.locator("murmur-chat .panel").boundingBox();
    const viewport = await page.evaluate(() => [document.documentElement.clientWidth, innerHeight]);
    expect(box?.width).toBeCloseTo(viewport[0] ?? 0, 0);
    expect(box?.height).toBeCloseTo(viewport[1] ?? 0, 0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("the wide tables of the guide scroll with the keyboard", async ({ page }) => {
    // Both languages, without the redirect to the browser's.
    await page.addInitScript(() => localStorage.setItem("murmur-site-lang", "stay"));
    for (const path of ["/guide.html", "/fr/guide.html"]) {
      await page.goto(path);
      const { violations } = await new AxeBuilder({ page })
        .withRules(["scrollable-region-focusable"])
        .analyze();
      expect(violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ")))).toEqual([]);
    }
  });

  test("the text to paste in the playground does not make iOS zoom", async ({ page }) => {
    await page.goto("/playground.html");
    const size = await page.locator("#paste").evaluate((el) => getComputedStyle(el).fontSize);
    expect(Number.parseFloat(size)).toBeGreaterThanOrEqual(16);
  });
});

test.describe("accessibility (axe, WCAG 2.2 AA)", () => {
  for (const path of ["/", "/fr/", "/guide.html", "/playground.html", "/page.html"]) {
    test(path, async ({ page }) => {
      await page.route(/models\.dev|openrouter\.ai/, (r) => r.abort());
      await page.goto(path);
      await page.waitForTimeout(300);
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      const serious = violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
      expect(serious).toEqual([]);
    });
  }
});
