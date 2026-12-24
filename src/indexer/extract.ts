import { type Section, slugify } from "../rag/chunk";

/** Elements never worth indexing: navigation, chrome, scripts, and murmur itself. */
export const DEFAULT_EXCLUDE =
  "script,style,noscript,template,svg,canvas,iframe,nav,header,footer,aside,form,button,dialog,[hidden],[aria-hidden='true'],[data-murmur-ignore],murmur-chat";

/** Where the content of a page is looked for, first match wins. */
export const DEFAULT_ROOT = "main,article,[role='main'],body";

/** Never read, not even as part of a title or a heading: nobody sees it, or the owner said no. */
const HIDDEN =
  "script,style,noscript,template,svg,[hidden],[aria-hidden='true'],[data-murmur-ignore],murmur-chat";

/** What the owner left out on purpose: `data-murmur-ignore`, and the selectors they added. */
function ignoredBy(exclude: string): string {
  const own = exclude
    .replace(DEFAULT_EXCLUDE, "")
    .replace(/,\s*,/, ",")
    .replace(/^[\s,]+|[\s,]+$/g, "");
  return own ? `[data-murmur-ignore],${own}` : "[data-murmur-ignore]";
}

const oneLine = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** What `<title>` says, unless the owner left it out. */
function documentTitle(doc: Document, ignored: string): string {
  const title = doc.querySelector("title");
  return title?.matches(ignored) ? "" : oneLine(title?.textContent);
}

/** The text of an element without its hidden parts. */
function visibleText(el: Element, hidden: string): string {
  const read = (node: Node): string => {
    if (node.nodeType === 3) return node.textContent ?? "";
    if (node.nodeType !== 1 || (node as Element).matches(hidden)) return "";
    return Array.from(node.childNodes).map(read).join("");
  };
  return oneLine(read(el));
}

/**
 * What names a page: its own heading, since `<title>` often carries the site name too. A heading
 * the owner left out names nothing, and neither does a `<title>` that repeats it.
 */
function pageTitle(doc: Document, base: Element, hidden: string, ignored: string): string {
  const headings = Array.from(base.querySelectorAll("h1"));
  for (const h1 of headings) {
    const title = h1.closest(hidden) ? "" : visibleText(h1, hidden);
    if (title) return title;
  }
  const title = documentTitle(doc, ignored);
  const left = headings
    .flatMap((h1) => (h1.closest(ignored) ? [h1] : Array.from(h1.querySelectorAll(ignored))))
    .map((el) => oneLine(el.textContent));
  return left.some((text) => text && title.includes(text)) ? "" : title;
}

const BLOCK =
  /^(P|LI|DT|DD|PRE|BLOCKQUOTE|TABLE|TR|FIGCAPTION|DIV|SECTION|ARTICLE|UL|OL|DL|MAIN|H[1-6])$/;

export interface ExtractOptions {
  /** CSS selector of the content root. Default {@link DEFAULT_ROOT}. */
  root?: string;
  /** CSS selector of elements to skip. Default {@link DEFAULT_EXCLUDE}. */
  exclude?: string;
}

/**
 * Title and sections of a page: text grouped under its h1–h3 headings, with their fragment.
 * What is excluded is left out of the title and of the headings too; a page whose content is
 * excluded as a whole has neither.
 */
export function extractSections(
  doc: Document,
  { root = DEFAULT_ROOT, exclude = DEFAULT_EXCLUDE }: ExtractOptions = {},
): { title: string; sections: Section[] } {
  const ignored = ignoredBy(exclude);
  const hidden = `${HIDDEN},${ignored}`;
  const roots = root
    .split(",")
    .map((sel) => doc.querySelector(sel.trim()))
    .filter((el): el is Element => !!el);
  // Only what the owner left out rules a root out from above: some sites put everything in a form.
  const base = roots.find((el) => !el.matches(hidden) && !el.closest(ignored));
  if (!base) {
    const title = roots.length ? "" : documentTitle(doc, ignored);
    return { title, sections: [] };
  }
  const title = pageTitle(doc, base, hidden, ignored);

  const sections: Section[] = [];
  let cur: Section = { heading: "", anchor: "", text: "" };
  const slugs = new Map<string, number>();

  // Lines count inside <pre>: two commands on one line are another command.
  const walk = (node: Node, pre = false) => {
    if (node.nodeType === 3) {
      const text = node.textContent ?? "";
      cur.text += pre ? text : text.replace(/\s+/g, " ");
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.matches(exclude)) return;
    const tag = el.tagName.toUpperCase();
    if (/^H[1-3]$/.test(tag)) {
      sections.push(cur);
      const heading = visibleText(el, hidden);
      // A real id (the heading's, else its section's) is linkable as is, even when shared;
      // a slug made from the text is numbered on repeats, as GitHub does.
      let anchor = el.id || el.closest("[id]")?.id || "";
      if (!anchor && heading) {
        const base = slugify(heading);
        const n = slugs.get(base) ?? 0;
        slugs.set(base, n + 1);
        anchor = n ? `${base}-${n}` : base;
      }
      cur = { heading, anchor, text: "" };
      return;
    }
    if (tag === "BR") cur.text += "\n";
    // Table cells of a row read as "a | b", not "ab".
    if ((tag === "TD" || tag === "TH") && !/(^|\n)\s*$/.test(cur.text)) cur.text += " | ";
    const block = BLOCK.test(tag);
    if (block) cur.text += "\n\n";
    if (tag === "LI") cur.text += "- ";
    for (const child of Array.from(el.childNodes)) walk(child, pre || tag === "PRE");
    if (block) cur.text += "\n\n";
  };

  for (const child of Array.from(base.childNodes)) walk(child);
  sections.push(cur);
  return {
    title,
    sections: sections
      .map((s) => ({
        ...s,
        text: s.text
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim(),
      }))
      .filter((s) => s.text),
  };
}
