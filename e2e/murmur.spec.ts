import { expect, type Page, test } from "@playwright/test";

// The live catalog would reach models.dev and OpenRouter: keep tests on the bundled fallback.
async function offlineCatalog(page: Page) {
  await page.route(/models\.dev|openrouter\.ai/, (route) => route.abort());
}

test("proxy mode: answers with citations and no settings screen", async ({ page }) => {
  await offlineCatalog(page);
  await page.goto("/proxy.html");
  const widget = page.locator("murmur-chat");
  const input = widget.getByRole("textbox");
  await input.fill("How do I add murmur to my site?");
  await input.press("Enter");
  const log = widget.getByRole("log");
  await expect(log).toContainText("one script tag");
  await expect(log.locator("a.cite").first()).toHaveAttribute("href", /^\/([\w-]+\.html)?#./);
  await expect(log.locator("ol.sources li")).toHaveCount(2);
  await expect(widget.getByRole("button", { name: "AI settings" })).toBeHidden();
});

test("when the site's storage is full, a visitor's settings say they will not last", async ({
  page,
}) => {
  await offlineCatalog(page);
  // On a GitHub Pages user site, every project page shares one origin and one quota.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "gpu", { configurable: true, value: undefined });
    Storage.prototype.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
  });
  await page.goto("/");
  const widget = page.locator("#handset murmur-chat");
  await page.getByRole("button", { name: "How do I add it to my site?" }).click();
  await expect(widget.locator(".consent")).toContainText("no WebGPU");
  await widget.getByRole("button", { name: "Use an API key instead" }).click();
  await expect(widget.getByText("Connect an AI model")).toBeVisible();
  await widget.getByLabel("Local server (Ollama, LM Studio)").check();
  await widget.getByLabel("Server URL").fill("http://localhost:4317/mock/v1");
  await widget.getByLabel("Model", { exact: true }).last().fill("mock");
  await widget.getByRole("button", { name: "Save and chat" }).click();
  await expect(widget.getByRole("alert")).toContainText("Storage for this site is full");
  await expect(widget.getByRole("log")).toContainText("one script tag");
});

test("the in-browser model comes first, a visitor's key can replace it, then the board patches cords", async ({
  page,
}) => {
  await offlineCatalog(page);
  // A deterministic browser without WebGPU: the prompt then offers the key straight away.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "gpu", { configurable: true, value: undefined }),
  );
  await page.goto("/");
  const widget = page.locator("#handset murmur-chat");
  await page.getByRole("button", { name: "How do I add it to my site?" }).click();
  await expect(widget.locator(".consent")).toContainText("no WebGPU");
  await widget.getByRole("button", { name: "Use an API key instead" }).click();
  await expect(widget.getByText("Connect an AI model")).toBeVisible();
  await widget.getByLabel("Local server (Ollama, LM Studio)").check();
  await widget.getByLabel("Server URL").fill("http://localhost:4317/mock/v1");
  await widget.getByLabel("Model", { exact: true }).last().fill("mock");
  await widget.getByRole("button", { name: "Save and chat" }).click();
  await expect(widget.getByRole("log")).toContainText("one script tag");
  await expect(page.locator("#cords path.core")).toHaveCount(2);
  await expect(page.locator("#oplog")).toContainText("Patched to");
  await expect(page.locator(".socket.patched")).toHaveCount(2);
  // Cords are dressed around the panel: none crosses a name, a lamp, a strip or another jack.
  await page.waitForTimeout(1200);
  const crossings = await page.evaluate(() => {
    const svg = document.getElementById("cords") as unknown as SVGSVGElement;
    const origin = svg.getBoundingClientRect();
    const hit = (r: DOMRect, x: number, y: number) =>
      x > r.left && x < r.right && y > r.top && y < r.bottom;
    const obstacles = [
      ...document.querySelectorAll("#jackfield .tag, #jackfield .lamp, #jackfield .strip"),
    ].map((el) => el.getBoundingClientRect());
    const jacks = [...document.querySelectorAll("#jackfield .jack")].map((el) =>
      el.getBoundingClientRect(),
    );
    let count = 0;
    for (const path of svg.querySelectorAll<SVGPathElement>("path.core")) {
      const length = path.getTotalLength();
      const end = path.getPointAtLength(length);
      for (let at = 0; at < length; at += 4) {
        const p = path.getPointAtLength(at);
        const [x, y] = [p.x + origin.left, p.y + origin.top];
        const own = Math.hypot(p.x - end.x, p.y - end.y) < 30;
        if (obstacles.some((r) => hit(r, x, y)) || (!own && jacks.some((r) => hit(r, x, y))))
          count++;
      }
    }
    return count;
  });
  expect(crossings).toBe(0);

  // The key stays the choice after a reload, until the visitor switches back.
  await page.reload();
  await page.getByRole("button", { name: "Where is my API key stored?" }).click();
  await expect(page.locator("#handset murmur-chat").locator(".consent")).toHaveCount(0);
  await expect(page.locator("#handset murmur-chat").getByRole("log")).toContainText(
    "one script tag",
  );
});

test("configurator writes the snippet", async ({ page }) => {
  await page.goto("/#wire");
  await page.getByLabel("Title").fill('Ask "Acme"');
  await page.getByRole("radio", { name: /My Worker holds the key/ }).check({ force: true });
  await page.getByLabel("Proxy URL").fill("https://proxy.example/v1");
  const snippet = page.locator("#wire-snippet");
  await expect(snippet).toContainText('data-endpoint="https://proxy.example/v1"');
  await expect(snippet).toContainText('data-title="Ask &quot;Acme&quot;"');
});

test("French pages are French, with their own index", async ({ page }) => {
  await page.goto("/fr/");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Votre site répond à ses visiteurs.",
  );
  const index = await (await page.request.get("/fr/murmur-index.json")).json();
  expect(index.docs[0].url).toBe("/fr/");
});

test("a French browser reads the English page until French is picked", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ locale: "fr-FR" });
  const page = await context.newPage();
  await page.goto(new URL("/guide.html", baseURL).href);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveURL(new URL("/guide.html", baseURL).href);
  await page.locator("header a.lang").click();
  await expect(page).toHaveURL(new URL("/fr/guide.html", baseURL).href);
  await context.close();
});

test("the sitemap lists every page, and each names its own address and a title of its own", async ({
  request,
}) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const pages = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? "");
  expect(pages).toHaveLength(6);
  const titles = new Set<string>();
  for (const url of pages) {
    const html = await (await request.get(new URL(url).pathname)).text();
    expect(html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]).toBe(url);
    titles.add(html.match(/<title>([^<]+)<\/title>/)?.[1] ?? "");
  }
  expect(titles.size).toBe(pages.length);
});

test("playground indexes pasted text", async ({ page }) => {
  await page.goto("/playground.html");
  await page.getByRole("button", { name: "Use a sample" }).click();
  await expect(page.locator("#stats")).toContainText("passages indexed");
  await expect(page.locator("#bench-handset murmur-chat")).toBeAttached();
});

test("the playground keeps the files chosen last, whichever is read first", async ({ page }) => {
  await page.addInitScript(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === "big.md") await new Promise((done) => setTimeout(done, 800));
      return read.call(this);
    };
  });
  await page.goto("/playground.html");
  const file = (name: string, text: string) => ({
    name,
    mimeType: "text/markdown",
    buffer: Buffer.from(text),
  });
  const files = page.locator("#files");
  await files.setInputFiles(file("big.md", "## One\n1\n## Two\n2\n## Three\n3"));
  await files.setInputFiles(file("small.md", "## Price\n12 euros"));
  await expect(page.locator("#stats")).toContainText("1 passage");
  await page.waitForTimeout(1200);
  await expect(page.locator("#stats")).toContainText("1 passage");
  await expect(page.locator("#bench-handset murmur-chat")).toHaveCount(1);
});
