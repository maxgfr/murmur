import { expect, test } from "bun:test";
import { answerText } from "../src/widget/copy";

const base = "https://bakery.example/fr/";

test("a copied answer carries the numbers on screen and the full address of its sources", () => {
  // The model cited passages 4 and 2: on screen they are 1 and 2.
  const labels = new Map([
    [4, 1],
    [2, 2],
  ]);
  const text = answerText(
    "Open from **7 am** [4], closed on Monday [2]. Type `a[2]` to check.\n",
    (n) => labels.get(n),
    [
      { label: 1, title: "Hours › Week", href: "/hours#week" },
      { label: 2, title: "Home", href: "../#closed" },
    ],
    "Sources",
    base,
  );
  expect(text).toBe(
    "Open from **7 am** [1], closed on Monday [2]. Type `a[2]` to check.\n\n" +
      "Sources\n" +
      "[1] Hours › Week: https://bakery.example/hours#week\n" +
      "[2] Home: https://bakery.example/#closed",
  );
});

test("a link whose text is a number keeps it", () => {
  const labels = new Map([
    [2, 1],
    [4, 2],
  ]);
  const text = answerText(
    "Page [2](/p/2) says so [2][4] (more).",
    (n) => labels.get(n),
    [],
    "",
    base,
  );
  expect(text).toBe("Page [2](/p/2) says so [1][2] (more).");
});

test("an answer without a source is copied alone", () => {
  expect(answerText("Hello.", () => undefined, [], "Sources", base)).toBe("Hello.");
});
