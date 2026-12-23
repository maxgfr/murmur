import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { indexPages } from "../src/indexer/index";
import { bm25Retriever } from "../src/rag/retriever";

const read = (path: string) => readFileSync(new URL(`../site/${path}`, import.meta.url), "utf8");
const parseHtml = (html: string) => parseHTML(html).document as unknown as Document;

describe("the demo's own questions", () => {
  for (const [lang, quickStart] of [
    ["en", "quick-start"],
    ["fr", "demarrage-rapide"],
  ] as const) {
    test(`"How do I add it to my site?" finds the quick start first (${lang})`, async () => {
      const html = `<html><body><main>${read(`content/${lang}/guide.html`)}</main></body></html>`;
      const index = indexPages([{ url: "/guide.html", html }], { parseHtml });
      const question = JSON.parse(read(`i18n/${lang}.json`))["board.q1"] as string;
      const [first] = await bm25Retriever(index).search(question);
      expect(first?.anchor).toBe(quickStart);
    });
  }
});
