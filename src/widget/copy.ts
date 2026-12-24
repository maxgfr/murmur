import { outsideCode } from "../rag/ground";

/** A source under an answer, with the number its citations carry on screen. */
export interface ShownSource {
  label: number;
  title: string;
  href: string;
}

/**
 * An answer as it is pasted elsewhere: its Markdown, each `[n]` renumbered as on screen, then the
 * sources with their full addresses. `labelOf` gives the number on screen of passage `n`.
 */
export function answerText(
  content: string,
  labelOf: (n: number) => number | undefined,
  sources: ShownSource[],
  heading: string,
  base: string,
): string {
  const body = outsideCode(content, (prose) =>
    // Not the text of a link, "[2](/page)": the screen shows it as it is.
    prose.replace(/\[(\d{1,2})\](?!\([^)\s]+\))/g, (cite, n: string) => {
      const label = labelOf(Number(n));
      return label ? `[${label}]` : cite;
    }),
  ).trim();
  if (!sources.length) return body;
  const lines = sources.map((s) => `[${s.label}] ${s.title}: ${new URL(s.href, base).href}`);
  return `${body}\n\n${heading}\n${lines.join("\n")}`;
}
