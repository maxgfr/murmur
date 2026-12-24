import { beforeEach, describe, expect, test } from "bun:test";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { buildIndex } from "../src/rag/chunk";
import { ChatSession, type ChatTurn, SetupNeeded } from "../src/widget/session";
import { installBrowserGlobals, visit } from "./stubs";

const index = buildIndex([
  {
    url: "/pricing/",
    title: "Pricing",
    sections: [{ heading: "Plans", anchor: "plans", text: "The Pro plan costs 12 euros a month." }],
  },
]);

const finish = {
  type: "finish" as const,
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
};

function model(text: string, reason: "stop" | "length" = "stop") {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: text },
        { type: "text-end", id: "t" },
        { ...finish, finishReason: { unified: reason, raw: reason } },
      ]),
    }),
  });
}

beforeEach(() => installBrowserGlobals());

describe("ChatSession", () => {
  test("answers in the browser by default; your model, then a proxy, come first", () => {
    expect(new ChatSession({ model: model("x") }).mode).toBe("custom");
    expect(new ChatSession({ llm: { endpoint: "https://p.test/v1" } }).mode).toBe("proxy");
    expect(new ChatSession({ llm: { provider: "openai" } }).mode).toBe("local");
    expect(new ChatSession({}).mode).toBe("local");
    expect(new ChatSession({ local: false }).mode).toBe("visitor");
    expect(new ChatSession({ llm: { endpoint: "https://p.test/v1" } }).localAllowed).toBe(false);
  });

  test("the visitor can switch to their own key and back", () => {
    const session = new ChatSession({});
    session.useLocal(false);
    expect(session.mode).toBe("visitor");
    expect(new ChatSession({}).mode).toBe("visitor");
    session.useLocal(true);
    expect(new ChatSession({}).mode).toBe("local");
  });

  test("preferences without a key keep the browser model", async () => {
    localStorage.setItem("murmur-llm", JSON.stringify({ providerId: "openai", model: "gpt-x" }));
    const session = new ChatSession({});
    expect(session.mode).toBe("local");
    await session.settleChoice();
    expect(session.mode).toBe("local");
  });

  test("answers, keeps the sources and persists the conversation for the tab", async () => {
    const session = new ChatSession({ index, model: model("12 euros [1].") });
    const seen: string[] = [];
    const turn = await session.ask(
      "pro plan price?",
      (text) => seen.push(text),
      new AbortController().signal,
    );
    expect(turn.content).toBe("12 euros [1].");
    expect(turn.cited).toEqual([1]);
    expect(turn.passages?.[0]).toEqual({
      url: "/pricing/",
      anchor: "plans",
      title: "Pricing",
      heading: "Plans",
    });
    expect(seen.at(-1)).toBe("12 euros [1].");

    const again = new ChatSession({ index, model: model("") });
    expect(again.turns.map((t) => t.role)).toEqual(["user", "assistant"]);
    again.clear();
    expect(new ChatSession({ index, model: model("") }).turns).toEqual([]);
  });

  test("keeps separate histories per site section and storage key", async () => {
    const a = new ChatSession({ index, model: model("a"), storageKey: "one" });
    await a.ask("plan", () => {}, new AbortController().signal);
    expect(new ChatSession({ index, model: model(""), storageKey: "two" }).turns).toEqual([]);
  });

  test("records a provider failure on the turn instead of throwing", async () => {
    const failing = new MockLanguageModelV4({
      doStream: async () => {
        throw Object.assign(new Error("Incorrect API key"), { statusCode: 401 });
      },
    });
    const turn = await new ChatSession({ index, model: failing }).ask(
      "plan",
      () => {},
      new AbortController().signal,
    );
    expect(turn.error?.split("|")[0]).toBeTruthy();
    expect(turn.content).toBe("");
  });

  test("with the in-browser model turned off, a visitor without a key must set one up first", async () => {
    const session = new ChatSession({ index, llm: { provider: "openai" }, local: false });
    expect(await session.needsSetup()).toBe(true);
    await expect(
      session.ask("plan", () => {}, new AbortController().signal),
    ).rejects.toBeInstanceOf(SetupNeeded);
    expect(session.turns).toEqual([]);
  });

  test("a proxy needs no setup", async () => {
    const session = new ChatSession({ index, llm: { endpoint: "https://p.test/v1", model: "m" } });
    expect(await session.needsSetup()).toBe(false);
    expect(await session.settings()).toMatchObject({
      customEndpoint: "https://p.test/v1",
      customModel: "m",
      apiKey: "",
    });
  });

  /** What the model was sent, as `role: text`, without the instructions. */
  const sent = (mock: MockLanguageModelV4) =>
    (mock.doStreamCalls.at(-1)?.prompt ?? [])
      .filter((m) => m.role !== "system")
      .map((m) => {
        const text = Array.isArray(m.content)
          ? m.content.map((part) => ("text" in part ? part.text : "")).join("")
          : m.content;
        return `${m.role}: ${text}`;
      });

  test("an answer stopped before its first word is not sent with the next question", async () => {
    const mock = model("12 euros [1].");
    const session = new ChatSession({ index, model: mock });
    const stopped = new AbortController();
    stopped.abort();
    const turn = await session.ask("first?", () => {}, stopped.signal);
    expect(turn.interrupted).toBe(true);

    // Providers refuse a message without content: every later question would fail.
    await session.ask("plan price?", () => {}, new AbortController().signal);
    expect(sent(mock)).toEqual(["user: plan price?"]);
  });

  test("an answer that failed takes its question out of the conversation", async () => {
    let broken = true;
    const mock = new MockLanguageModelV4({
      doStream: async (options) => {
        if (broken) throw new Error("down");
        return model("12 euros [1].").doStream(options);
      },
    });
    const session = new ChatSession({ index, model: mock });
    await session.ask("first?", () => {}, new AbortController().signal);
    broken = false;
    await session.ask("plan price?", () => {}, new AbortController().signal);
    await session.ask("and again?", () => {}, new AbortController().signal);
    expect(sent(mock)).toEqual(["user: plan price?", "assistant: 12 euros.", "user: and again?"]);
  });

  test("an answer cut by a reload keeps its words, and says that it is not whole", async () => {
    const session = new ChatSession({ index, model: model("12 euros [1].") });
    let afterReload: ChatSession | null = null;
    const turn = await session.ask(
      "plan price?",
      () => {
        // What the widget does when the page goes away.
        session.persist();
        afterReload ??= new ChatSession({ index, model: model("") });
      },
      new AbortController().signal,
    );
    expect(turn.interrupted).toBeUndefined();
    expect((afterReload as ChatSession | null)?.turns.at(-1)).toMatchObject({
      content: "12 euros [1].",
      interrupted: true,
    });
  });

  test("an answer that hit the model's length limit is not shown as whole", async () => {
    const session = new ChatSession({ index, model: model("12 euros a", "length") });
    const turn = await session.ask("plan price?", () => {}, new AbortController().signal);
    expect(turn).toMatchObject({ content: "12 euros a", interrupted: true });
    expect(new ChatSession({ index }).turns.at(-1)?.interrupted).toBe(true);
  });

  test("asking again keeps the old answer until there is a new one", async () => {
    const ask = async (session: ChatSession, again?: ChatTurn) =>
      session.ask("plan price?", () => {}, new AbortController().signal, again);
    const cut = new ChatSession({ index, model: model("12 eur", "length") });
    const old = await ask(cut);
    await cut.ask("later?", () => {}, new AbortController().signal);

    let answer: ReturnType<typeof model> | null = null;
    const mock = new MockLanguageModelV4({
      doStream: async (options) => {
        if (!answer) throw new Error("down");
        return answer.doStream(options);
      },
    });
    const session = new ChatSession({ index, model: mock });
    const kept = session.turns[1];
    expect((await ask(session, kept)).error).toBeTruthy();
    expect(session.turns.map((t) => t.content)).toEqual([
      "plan price?",
      old.content,
      "later?",
      "12 eur",
    ]);

    // In its place, and asked without what was said after it.
    answer = model("12 euros [1].");
    await ask(session, kept);
    expect(sent(mock)).toEqual(["user: plan price?"]);
    expect(new ChatSession({ index }).turns.map((t) => t.content)).toEqual([
      "plan price?",
      "12 euros [1].",
      "later?",
      "12 eur",
    ]);
  });

  test("a second try cut sooner than the first does not take its place", async () => {
    const ask = (session: ChatSession, again?: ChatTurn) =>
      session.ask("plan price?", () => {}, new AbortController().signal, again);
    await ask(new ChatSession({ index, model: model("12 euros a mon", "length") }));
    const shorter = new ChatSession({ index, model: model("12", "length") });
    await ask(shorter, shorter.turns[1]);
    expect(new ChatSession({ index }).turns[1]?.content).toBe("12 euros a mon");
    const longer = new ChatSession({ index, model: model("12 euros a month, or", "length") });
    await ask(longer, longer.turns[1]);
    expect(new ChatSession({ index }).turns[1]?.content).toBe("12 euros a month, or");
  });

  test("what another model answered is only sent once the visitor agrees", async () => {
    const mock = model("12 euros [1].");
    const { historyKey } = new ChatSession({ index }) as unknown as { historyKey: string };
    const saved = [
      { id: "q", role: "user", content: "am I ill?" },
      { id: "a", role: "assistant", content: "Perhaps.", cited: [], sentTo: ["local"] },
    ];
    sessionStorage.setItem(historyKey, JSON.stringify(saved));
    const session = new ChatSession({ index, model: mock });
    await session.ask("plan price?", () => {}, new AbortController().signal);
    expect(sent(mock)).toEqual(["user: plan price?"]);

    // Still on screen, and one press away.
    expect(session.turns[1]?.content).toBe("Perhaps.");
    const withheld = await session.withheld();
    expect(withheld?.answers.map((t) => t.content)).toEqual(["Perhaps."]);
    if (withheld) session.share(withheld);
    expect(await session.withheld()).toBeNull();
    const reloaded = new ChatSession({ index, model: mock });
    await reloaded.ask("so?", () => {}, new AbortController().signal);
    expect(sent(mock)[0]).toBe("user: am I ill?");
  });

  test("another model of the same provider is another one to agree to", async () => {
    const { historyKey } = new ChatSession({ index }) as unknown as { historyKey: string };
    const saved = [
      { id: "q", role: "user", content: "am I ill?" },
      { id: "a", role: "assistant", content: "Perhaps.", cited: [], sentTo: ["local"] },
    ];
    sessionStorage.setItem(historyKey, JSON.stringify(saved));
    const session = new ChatSession({ index, local: false });
    const choose = (model: string) =>
      session.keepForPage({ apiKey: "k", providerId: "openrouter", model });
    choose("one/a");
    const withheld = await session.withheld();
    if (withheld) session.share(withheld);
    expect(await session.withheld()).toBeNull();
    // OpenRouter would hand the same exchange to another company.
    choose("two/b");
    expect((await session.withheld())?.answers.map((t) => t.content)).toEqual(["Perhaps."]);
    choose("one/a");
    expect(await session.withheld()).toBeNull();
  });

  test("another set of documents is another conversation", async () => {
    const notes = (text: string) =>
      buildIndex([{ url: "#a", title: "Notes", sections: [{ heading: "", anchor: "", text }] }]);
    const first = new ChatSession({ index: notes("The plan is secret."), model: model("Yes.") });
    await first.ask("the plan?", () => {}, new AbortController().signal);

    expect(new ChatSession({ index: notes("Another plan.") }).turns).toEqual([]);
    expect(new ChatSession({ index: "murmur-index.json" }).turns).toEqual([]);
    expect(new ChatSession({ index: notes("The plan is secret.") }).turns).toHaveLength(2);
  });

  test("answers found in another index of the site are not sent", async () => {
    const retriever = { search: async () => [] };
    const french = new ChatSession({ retriever, model: model("Douze euros.") });
    await french.ask("le prix du plan ?", () => {}, new AbortController().signal);
    // The same tab and section, with an index of its own this time.
    const mock = model("12 euros.");
    const english = new ChatSession({ model: mock });
    expect(english.turns).toHaveLength(2);
    (english as unknown as { loadIndex: () => unknown }).loadIndex = async () => index;
    await english.ask("plan price?", () => {}, new AbortController().signal);
    expect(sent(mock)).toEqual(["user: plan price?"]);
  });

  test("an answer cut under an older version is not a page that says nothing", () => {
    const { historyKey } = new ChatSession({}) as unknown as { historyKey: string };
    const saved = [
      { role: "user", content: "cut?" },
      { role: "assistant", content: "" },
      { role: "user", content: "nothing found?" },
      { role: "assistant", content: "", passages: [], cited: [] },
    ];
    sessionStorage.setItem(historyKey, JSON.stringify(saved));
    const { turns } = new ChatSession({});
    expect(turns.map((t) => t.interrupted)).toEqual([undefined, true, undefined, undefined]);
  });

  describe("two pages of one tab", () => {
    const page = () => new ChatSession({ index, model: model("12 euros [1].") });
    const ask = (session: ChatSession, question: string) =>
      session.ask(question, () => {}, new AbortController().signal);
    const asked = () => page().turns.flatMap((t) => (t.role === "user" ? [t.content] : []));

    test("a page brought back by Back does not write over what was said since", async () => {
      const home = page();
      await ask(home, "on home?");
      await ask(page(), "on the guide?");
      home.persist(); // what leaving it, or reloading it, does
      expect(asked()).toEqual(["on home?", "on the guide?"]);
      await ask(home, "home again?");
      expect(asked()).toEqual(["on home?", "on the guide?", "home again?"]);
    });

    test("the conversation follows a click on a source to any page of the site", async () => {
      visit("/");
      await ask(page(), "on home?");
      for (const path of ["/guide.html", "/docs/install/"]) {
        visit(path);
        expect(asked()).toEqual(["on home?"]);
      }
    });

    test("two projects of one GitHub Pages address each keep their own", async () => {
      visit("/one/", "someone.github.io");
      await ask(page(), "on one?");
      visit("/one/guide.html", "someone.github.io");
      expect(asked()).toEqual(["on one?"]);
      visit("/two/", "someone.github.io");
      expect(asked()).toEqual([]);
    });

    test("what one page cleared does not come back from the other", async () => {
      const home = page();
      await ask(home, "on home?");
      const guide = page();
      guide.clear();
      await ask(guide, "on the guide?");
      home.persist();
      expect(asked()).toEqual(["on the guide?"]);
    });

    test("an answer that ends after the other page wrote is saved whole", async () => {
      const home = page();
      let left = false;
      await home.ask(
        "on home?",
        async () => {
          if (left) return;
          left = true;
          home.persist();
          const guide = page();
          guide.turns.push({ role: "user", content: "x" }, { role: "assistant", content: "y" });
          guide.persist();
        },
        new AbortController().signal,
      );
      const turns = page().turns;
      expect(turns.map((t) => t.content)).toEqual(["on home?", "12 euros.", "x", "y"]);
      expect(turns[1]?.interrupted).toBeUndefined();
    });
  });

  test("starts empty from a saved conversation it cannot read", () => {
    const { historyKey } = new ChatSession({}) as unknown as { historyKey: string };
    for (const saved of ["{", "null", '{"turns":[]}', "[null, 3]", '[{"role":"user"}]']) {
      sessionStorage.setItem(historyKey, saved);
      expect(new ChatSession({}).turns).toEqual([]);
    }
    sessionStorage.setItem(
      historyKey,
      JSON.stringify([
        { role: "user", content: "kept" },
        { role: "assistant", content: "left out", passages: "none" },
      ]),
    );
    expect(new ChatSession({}).turns).toEqual([{ role: "user", content: "kept" }]);
  });

  test("a cleared conversation can be brought back", async () => {
    const session = new ChatSession({ index, model: model("12 euros [1].") });
    await session.ask("plan price?", () => {}, new AbortController().signal);
    const before = session.clear();
    expect(session.turns).toEqual([]);
    session.restore(before);
    expect(new ChatSession({ index }).turns).toHaveLength(2);
  });
});
