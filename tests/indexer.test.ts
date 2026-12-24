import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { pageOf, urlOf } from "../src/indexer/files";
import { DEFAULT_EXCLUDE, extractSections, indexPages } from "../src/indexer/index";

const parseHtml = (html: string) => parseHTML(html).document as unknown as Document;

const PAGE = `<!doctype html><html><head><title>Docs · Acme</title></head><body>
<nav>Home Pricing</nav>
<main>
  <h1>Getting started</h1>
  <p>Install the <strong>CLI</strong> first.</p>
  <h2 id="setup">Set up</h2>
  <ul><li>Run init</li><li>Run build</li></ul>
  <script>alert(1)</script>
  <div data-murmur-ignore>secret</div>
  <h2>Deploy now</h2>
  <p>Push to main.</p>
</main>
<footer>© Acme</footer>
</body></html>`;

describe("extractSections", () => {
  test("reads the main content under its headings", () => {
    const { title, sections } = extractSections(parseHtml(PAGE));
    expect(title).toBe("Getting started");
    expect(sections.map((s) => [s.heading, s.anchor])).toEqual([
      ["Getting started", "getting-started"],
      ["Set up", "setup"],
      ["Deploy now", "deploy-now"],
    ]);
    expect(sections[0]?.text).toBe("Install the CLI first.");
    expect(sections[1]?.text).toContain("- Run init");
    const all = sections.map((s) => s.text).join(" ");
    expect(all).not.toContain("alert");
    expect(all).not.toContain("secret");
    expect(all).not.toContain("Home Pricing");
  });
});

describe("indexPages", () => {
  test("indexes html, markdown and text pages", () => {
    const index = indexPages(
      [
        { url: "/docs/", html: PAGE },
        { url: "/readme", markdown: "# Readme\nHello" },
        { url: "/faq", title: "FAQ", text: "Yes." },
      ],
      { parseHtml },
    );
    expect(index.docs.map((d) => d.title)).toEqual(["Getting started", "Readme", "FAQ"]);
    expect(index.chunks.filter((c) => c.doc === 0)).toHaveLength(3);
    expect(index.chunks.at(-1)).toEqual({ doc: 2, anchor: "", heading: "", text: "Yes." });
  });
});

describe("files", () => {
  test("urlOf maps index.html to its folder", () => {
    expect(urlOf("site/docs/index.html", "site", "/")).toBe("/docs/");
    expect(urlOf("site/about.html", "site", "https://x.dev/blog")).toBe(
      "https://x.dev/blog/about.html",
    );
  });
  test("pageOf picks the format from the extension", () => {
    expect(pageOf("/a", "x", ".md")).toEqual({ url: "/a", markdown: "x" });
    expect(pageOf("/a", "x", ".htm")).toEqual({ url: "/a", html: "x" });
  });
});

describe("what the owner left out", () => {
  const page = (body: string, title = "Site") =>
    `<html><head><title>${title}</title></head><body>${body}</body></html>`;
  const read = (html: string, options = {}) => extractSections(parseHtml(html), options);

  test("is not the title, even when <title> repeats it", () => {
    const h1 = "<h1 data-murmur-ignore>Private</h1><p>Visible.</p>";
    expect(read(page(`<main>${h1}</main>`)).title).toBe("Site");
    expect(read(page(`<main>${h1}</main>`, "Private · Site")).title).toBe("");
    expect(read(page(`<main>${h1}<h1>Public</h1></main>`)).title).toBe("Public");
    const draft = page(`<main><div class="draft"><h1>Private</h1></div>x</main>`);
    expect(read(draft, { exclude: `${DEFAULT_EXCLUDE},.draft` }).title).toBe("Site");
  });

  test("is not the title when <title> itself is marked", () => {
    const html = page("<main><p>Visible.</p></main>", "For staff only");
    expect(read(html).title).toBe("For staff only");
    expect(read(html.replace("<title", "<title data-murmur-ignore")).title).toBe("");
  });

  test("is not in a heading or its anchor", () => {
    const html = `<main><h1>Plans <i data-murmur-ignore>internal</i></h1><p>a</p>
      <h2>Prices <i data-murmur-ignore>secret</i></h2><p>b</p></main>`;
    const { title, sections } = read(html);
    expect(title).toBe("Plans");
    expect(sections.map((s) => [s.heading, s.anchor])).toEqual([
      ["Plans", "plans"],
      ["Prices", "prices"],
    ]);
  });

  test("may be the whole page, which is then not in the index at all", () => {
    for (const html of [
      page("<main data-murmur-ignore><h1>Private</h1><p>secret</p></main>", "Private"),
      page("<main><p>secret</p></main>", "Private").replace("<body", "<body data-murmur-ignore"),
    ]) {
      const index = indexPages(
        [
          { url: "/private/", html },
          { url: "/faq", text: "Yes." },
        ],
        { parseHtml },
      );
      expect(JSON.stringify(index)).not.toMatch(/private|secret/i);
      expect(index.chunks.map((c) => index.docs[c.doc]?.url)).toEqual(["/faq"]);
    }
  });

  test("does not cost a page the title it shows in its header, or a site inside a form", () => {
    const html = `<form><main><header><h1>Guide</h1></header><p>text</p></main></form>`;
    const { title, sections } = read(page(html, "Guide · Acme"));
    expect(title).toBe("Guide");
    expect(sections[0]?.text).toBe("text");
  });
});

describe("extractSections edge cases", () => {
  test("skips hidden content and makes duplicate anchors unique", () => {
    const html = `<main><h2>Same</h2><p>one</p><p hidden>gone</p><p aria-hidden="true">gone too</p><h2>Same</h2><p>two</p></main>`;
    const { sections } = extractSections(parseHtml(html));
    expect(sections.map((s) => s.anchor)).toEqual(["same", "same-1"]);
    expect(sections.map((s) => s.text).join(" ")).not.toContain("gone");
  });
  test("a heading without id links to its section's real id, even when shared", () => {
    const html = `<main><section id="keys"><h2>Keys</h2><p>a</p><h3>Proxy</h3><p>b</p></section></main>`;
    expect(extractSections(parseHtml(html)).sections.map((s) => s.anchor)).toEqual([
      "keys",
      "keys",
    ]);
  });
  test("follows a custom content root and falls back to the body", () => {
    const html = `<body><div class="content"><h2>In</h2><p>kept</p></div><p>outside</p></body>`;
    expect(extractSections(parseHtml(html), { root: ".content" }).sections[0]?.text).toBe("kept");
    expect(
      extractSections(parseHtml(html))
        .sections.map((s) => s.text)
        .join(" "),
    ).toContain("outside");
  });
  test("a page without content gives no section", () => {
    expect(
      extractSections(parseHtml("<html><head><title>T</title></head><body></body></html>"))
        .sections,
    ).toEqual([]);
  });
  test("the lines of a code block stay lines", () => {
    const html = `<main><p>Then
      run:</p><pre><code><span>npm install</span>
<span>npm run build</span>
</code></pre></main>`;
    expect(extractSections(parseHtml(html)).sections[0]?.text).toBe(
      "Then run:\n\nnpm install\nnpm run build",
    );
  });
  test("table cells are kept apart", () => {
    const html =
      "<main><h2>Options</h2><table><tr><th>Option</th><th>Effect</th></tr><tr><td><code>--out</code></td><td>Where to write</td></tr></table></main>";
    const text = extractSections(parseHtml(html)).sections[0]?.text ?? "";
    expect(text).toContain("Option | Effect");
    expect(text).toContain("--out | Where to write");
  });
});
