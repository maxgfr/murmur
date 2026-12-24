import type { LanguageModel } from "ai";
import type { Murmur, Turn } from "../core/murmur";
import type { LlmConfig, LlmSettings, LlmSettingsStore } from "../llm/index";
import type { LoadProgress, LocalModelSpec } from "../local/index";
import type { Retriever } from "../rag/retriever";
import type { MurmurIndex, Passage } from "../rag/types";
import type { Messages } from "./i18n";

export interface WidgetOptions {
  /** URL of a `murmur index` JSON, or the index itself. Default: the page the widget is on. */
  index?: string | MurmurIndex;
  /** Your own retriever, instead of BM25 over `index`. */
  retriever?: Retriever;
  /** Provider, model and optional proxy (see `LlmConfig`). */
  llm?: LlmConfig;
  /** Your own AI SDK model: skips llm-connect and the settings view. */
  model?: LanguageModel | (() => LanguageModel | Promise<LanguageModel>);
  /** The owner's instructions to the assistant. */
  instructions?: string;
  /** Language of the interface and answers ("fr", "en"). Default: the page's, then the browser's. */
  lang?: string;
  /** Overrides of any interface string. */
  messages?: Partial<Messages>;
  position?: "bottom-right" | "bottom-left";
  /** Accent colour, any CSS colour. */
  accent?: string;
  theme?: "auto" | "light" | "dark";
  /** Fallback model catalog for the settings view. */
  catalogUrl?: string;
  /** Prefix of the storage keys. Default "murmur". */
  storageKey?: string;
  /** Open the panel on load. */
  open?: boolean;
  /**
   * How the widget answers, never with a key in the page. `auto` (default): the owner's proxy if
   * set, else the model in the visitor's browser with their own key as an option. `proxy`: only
   * `llm.endpoint`. `local`: only the in-browser model, no key settings. `key`: only each
   * visitor's own key.
   */
  mode?: WidgetMode;
  /**
   * When the in-browser model downloads (about 1.1 GB, once; then it loads from the browser's
   * cache): `consent` (default) after the visitor agrees on a prompt that names its size. The
   * others start without asking, which is the owner's call: `question` on the first question,
   * `open` when the panel opens, `idle` as soon as the page is idle. A model already in the cache
   * is prepared in the background whatever this says, without network.
   */
  preload?: Preload;
  /**
   * The model that runs in the visitor's browser on WebGPU, the default way to answer when there
   * is no proxy: LFM3 1.7B, about 1.1 GB downloaded once after the visitor agrees. Visitors can
   * still connect their own key in the AI settings. Pass your own spec to run another model, or
   * `false` to offer only the visitor's key.
   */
  local?: boolean | LocalModelSpec;
}

export interface ChatTurn extends Turn {
  /** Tells turns apart when two pages of one tab hold the same conversation. */
  id?: string;
  /** What the answer was found in (see `sourceOf`). */
  about?: string;
  /** Who was sent the exchange: whoever answered it, and whoever the visitor agreed to. */
  sentTo?: string[];
  passages?: Pick<Passage, "url" | "anchor" | "title" | "heading">[];
  cited?: number[];
  error?: string;
  /** Set until the answer is complete: what a stop, or leaving the page, cut short. */
  interrupted?: boolean;
}

export type WidgetMode = "auto" | "proxy" | "local" | "key";
export type Preload = "question" | "open" | "idle" | "consent";

/** Where the in-browser model is: not started, downloading or compiling, ready, or failed. */
export interface LocalState {
  status: "idle" | "loading" | "ready" | "error";
  progress?: LoadProgress;
}

type Mode = "custom" | "local" | "proxy" | "visitor";

/** What a model in the page is called in `ChatTurn.sentTo`: nothing left the device. */
const DEVICE = "local";

/** Earlier exchanges the current model is not sent, because another one answered them. */
export interface Withheld {
  to: string;
  answers: ChatTurn[];
}

/** Passages are cut down for a model running in the page: a long prompt is slow to read there. */
const LOCAL_SEARCH = { limit: 4, budgetTokens: 1500 };

/** Everything the widget does except drawing: index, model settings, history. */
export class ChatSession {
  turns: ChatTurn[] = [];
  private engine: { mode: Mode; murmur: Promise<Murmur> } | null = null;
  /** The settings the question under way is asked with. */
  private asking: LlmSettings | null = null;
  private readonly about: string;
  private storePromise: Promise<LlmSettingsStore> | null = null;
  private pageSettings: LlmSettings | null = null;
  // Choices localStorage refused (blocked, or full because another site on the same origin
  // filled it, as on a GitHub Pages user site): they hold until the page goes.
  private readonly choices = new Map<string, string | null>();
  private readonly historyKey: string;
  /** The conversation as this page last read it from the tab, or wrote it there. */
  private saved: string | null = null;
  private readonly key: string;
  private local: LocalState = { status: "idle" };
  private readonly localListeners = new Set<(state: LocalState) => void>();

  constructor(readonly options: WidgetOptions) {
    this.key = options.storageKey ?? "murmur";
    this.about = sourceOf(options);
    this.historyKey = `${this.key}-chat:${projectOf(location)}`;
    // An index given as an object is a set of documents of its own (pasted notes, one product):
    // its questions are not those asked about the site, or about the documents before.
    if (this.about.startsWith("data:")) this.historyKey += `:${this.about.slice(5)}`;
    try {
      this.saved = sessionStorage.getItem(this.historyKey);
    } catch {
      // Storage blocked: the conversation lasts for the page.
    }
    this.turns = savedTurns(this.saved);
  }

  private get configured(): WidgetMode {
    return this.options.mode ?? "auto";
  }

  /**
   * How this session answers: your own model; then the owner's proxy; then the visitor's own
   * key if they chose one; else the model in the browser.
   */
  get mode(): Mode {
    const m = this.configured;
    if (this.options.model) return "custom";
    if (m === "proxy" || (m === "auto" && this.options.llm?.endpoint)) return "proxy";
    if (m === "local") return "local";
    if (m === "key" || !this.localAllowed) return "visitor";
    return this.readChoice(`${this.key}-local`) === "0" ? "visitor" : "local";
  }

  /** Whether the in-browser model is offered at all. */
  get localAllowed(): boolean {
    const m = this.configured;
    if (this.options.model || m === "proxy" || m === "key") return false;
    if (m === "local") return true;
    return !this.options.llm?.endpoint && this.options.local !== false;
  }

  /** Whether visitors may connect their own key (the AI settings). */
  get keyAllowed(): boolean {
    const m = this.configured;
    if (this.options.model || m === "proxy" || m === "local") return false;
    return !this.options.llm?.endpoint;
  }

  /** Where the in-browser model is, and a way to follow it. */
  get localState(): LocalState {
    return this.local;
  }

  onLocalState(listener: (state: LocalState) => void): () => void {
    this.localListeners.add(listener);
    return () => this.localListeners.delete(listener);
  }

  private setLocal(state: LocalState): void {
    this.local = state;
    for (const listener of this.localListeners) listener(state);
  }

  /**
   * Starts loading the in-browser model now, in the background: downloads it if needed, then
   * compiles it. Does nothing outside the local mode or without WebGPU. Safe to call often.
   */
  async warmUp(): Promise<void> {
    if (this.mode !== "local" || this.local.status !== "idle") return;
    if (!(await this.canRunLocally())) return;
    const { loadLocalModel } = await import("../local/index");
    this.setLocal({ status: "loading" });
    try {
      await loadLocalModel(await this.localSpec(), (progress) =>
        this.setLocal({ status: "loading", progress }),
      );
      this.setLocal({ status: "ready" });
    } catch {
      this.setLocal({ status: "error" });
    }
  }

  /** A model already in the browser's cache is prepared right away: no network, no prompt. */
  async warmUpIfCached(): Promise<void> {
    if (this.mode === "local" && (await this.isCached())) await this.warmUp();
  }

  private async isCached(): Promise<boolean> {
    const { isLocalModelCached } = await import("../local/index");
    return isLocalModelCached(await this.localSpec());
  }

  get preload(): Preload {
    return this.options.preload ?? "consent";
  }

  /**
   * Before a question: a visitor who saved a key before the in-browser model became the default,
   * and never chose between the two, keeps their key.
   */
  async settleChoice(): Promise<void> {
    if (!this.localAllowed || !this.keyAllowed || this.readChoice(`${this.key}-local`) !== null)
      return;
    const [{ isConfigured }, store] = await Promise.all([import("../llm/index"), this.store()]);
    const saved = await store.load();
    if (saved && isConfigured(saved)) this.writeChoice(`${this.key}-local`, "0");
  }

  /** The in-browser model this session would run. */
  async localSpec(): Promise<LocalModelSpec> {
    const { local } = this.options;
    if (local && typeof local === "object") return local;
    return (await import("../local/index")).DEFAULT_LOCAL_MODEL;
  }

  private readChoice(key: string): string | null {
    return this.choices.has(key) ? (this.choices.get(key) ?? null) : readLocal(key);
  }

  private writeChoice(key: string, value: string | null): void {
    if (writeLocal(key, value)) this.choices.delete(key);
    else this.choices.set(key, value);
  }

  /** The visitor picks the in-browser model, or their own key. */
  useLocal(on: boolean): void {
    this.writeChoice(`${this.key}-local`, on ? "1" : "0");
    this.engine = null;
  }

  /** Whether the visitor has yet to agree to a download, unless the owner chose when it starts. */
  get needsDownloadConsent(): boolean {
    return (
      this.mode === "local" &&
      this.preload === "consent" &&
      this.local.status !== "ready" &&
      this.readChoice(`${this.key}-local-consent`) !== "1"
    );
  }

  /** Whether to ask before the next question: not when the model is in the cache already. */
  async mustAskToDownload(): Promise<boolean> {
    return this.needsDownloadConsent && !(await this.isCached());
  }

  agreeToDownload(): void {
    this.writeChoice(`${this.key}-local-consent`, "1");
  }

  /**
   * Takes in what another page of this tab saved since: a page the browser brings back with
   * "Back", or a frame, holds an older conversation. True when there was something new.
   */
  sync(): boolean {
    let stored: string | null;
    try {
      stored = sessionStorage.getItem(this.historyKey);
    } catch {
      return false;
    }
    if (stored === this.saved) return false;
    const mine = this.turns.slice(-KEPT);
    this.turns = mergeTurns(savedTurns(this.saved), mine, savedTurns(stored));
    this.saved = stored;
    return true;
  }

  persist(): void {
    this.sync();
    try {
      const turns = JSON.stringify(this.turns.slice(-KEPT));
      sessionStorage.setItem(this.historyKey, turns);
      this.saved = turns;
    } catch {
      // Storage full or blocked: the conversation lasts for the page.
    }
  }

  /** Starts over; returns what was there, for `restore`. */
  clear(): ChatTurn[] {
    this.sync();
    const before = this.turns;
    this.turns = [];
    this.persist();
    return before;
  }

  restore(turns: ChatTurn[]): void {
    this.sync();
    this.turns = [...turns, ...this.turns];
    this.persist();
  }

  /**
   * The questions that got an answer, with it. An answer that failed, or was stopped before its
   * first word, goes with its question: providers refuse an empty message, and a question
   * without its answer would be answered again. Answers found in other documents stay out too.
   */
  private answered(turns: ChatTurn[]): { question: ChatTurn; answer: ChatTurn }[] {
    return turns.flatMap((answer, i) => {
      const question = turns[i - 1];
      if (answer.role !== "assistant" || question?.role !== "user") return [];
      if (answer.error || !answer.content.trim()) return [];
      if (answer.about !== undefined && answer.about !== this.about) return [];
      return [{ question, answer }];
    });
  }

  /**
   * What of a conversation goes with a question: everything when the model runs on the device;
   * else only what this recipient was already sent, or the visitor agreed to send.
   */
  private history(turns: ChatTurn[], to: string): Turn[] {
    return this.answered(turns)
      .filter(({ answer }) => to === DEVICE || answer.sentTo?.includes(to))
      .flatMap(({ question, answer }) =>
        [question, answer].map(({ role, content }) => ({ role, content })),
      );
  }

  /**
   * Who a question goes to now: the owner's model, the device, the owner's proxy, or the model the
   * visitor chose. A provider such as OpenRouter passes each model's questions to another company.
   */
  private recipient(mode: Mode, settings: LlmSettings | null): string {
    if (mode === "custom") return "custom";
    if (mode === "local") return DEVICE;
    const server =
      settings?.customEndpoint || settings?.providerId || settings?.providerApi || "provider";
    if (mode === "proxy") return server;
    return `${server} ${settings?.customEndpoint ? settings.customModel : settings?.model}`;
  }

  /** Earlier exchanges kept from the current model, or null when it has them all. */
  async withheld(): Promise<Withheld | null> {
    const mode = this.mode;
    // Nothing to load, and nobody to name, while there is nothing to say.
    if (mode === "local" || !this.answered(this.turns).length) return null;
    const settings = await this.settings();
    if (!settings && mode !== "custom") return null;
    const to = this.recipient(mode, settings);
    const answers = this.answered(this.turns)
      .map(({ answer }) => answer)
      .filter(({ sentTo }) => sentTo && !sentTo.includes(to));
    return answers.length ? { to, answers } : null;
  }

  /** The visitor agrees that these exchanges go to that model too, with the next question. */
  share({ to, answers }: Withheld): void {
    const agreed = new Set(answers.map(({ id }) => id));
    for (const turn of this.turns)
      if (turn.id && agreed.has(turn.id)) turn.sentTo = [...(turn.sentTo ?? []), to];
    this.persist();
  }

  /** The visitor's settings form, created on first use. */
  store(): Promise<LlmSettingsStore> {
    this.storePromise ??= import("../llm/index").then((llm) => {
      const opts: { catalogUrl?: string; storageKey?: string } = {};
      if (this.options.catalogUrl) opts.catalogUrl = this.options.catalogUrl;
      if (this.options.storageKey) opts.storageKey = this.options.storageKey;
      return llm.visitorStore(this.options.llm ?? {}, opts);
    });
    return this.storePromise;
  }

  /**
   * Settings the visitor saved that the storage could not keep (full or blocked): they still
   * answer until the page goes, instead of asking for the key again at the next question.
   */
  keepForPage(settings: LlmSettings | null): void {
    this.pageSettings = settings;
    this.engine = null;
  }

  /** The settings to call, or null when the visitor has to set up a model first. */
  async settings(): Promise<LlmSettings | null> {
    const mode = this.mode;
    if (mode === "custom" || mode === "local") return null;
    const llm = await import("../llm/index");
    const config = this.options.llm ?? {};
    if (mode === "proxy") return llm.proxySettings(config);
    if (this.pageSettings) return this.pageSettings;
    return llm.resolveSettings({ ...config, endpoint: "" }, await this.store());
  }

  async needsSetup(): Promise<boolean> {
    return this.mode === "visitor" && !(await this.settings());
  }

  /** Whether a model can run in this browser at all. */
  async canRunLocally(): Promise<boolean> {
    return (await import("../local/index")).hasWebGPU();
  }

  private async loadIndex(): Promise<MurmurIndex> {
    const { index } = this.options;
    if (index && typeof index !== "string") return index;
    const { isMurmurIndex } = await import("../rag/chunk");
    if (index) {
      const res = await fetch(new URL(index, location.href));
      if (!res.ok) throw new Error(`murmur: index ${res.status}`);
      const data: unknown = await res.json();
      if (!isMurmurIndex(data)) throw new Error("murmur: not a murmur index");
      return data;
    }
    const { indexDocument } = await import("../indexer/index");
    return indexDocument(document, location.pathname + location.search);
  }

  private createEngine(mode: Mode): Promise<Murmur> {
    return (async () => {
      const [{ createMurmur }, retriever] = await Promise.all([
        import("../core/murmur"),
        this.options.retriever ??
          import("../rag/retriever").then(async (r) => r.bm25Retriever(await this.loadIndex())),
      ]);
      const local = mode === "local";
      const model =
        this.options.model ??
        (local
          ? async () => {
              const { localModel } = await import("../local/index");
              return localModel({
                spec: await this.localSpec(),
                onProgress: (progress) => this.setLocal({ status: "loading", progress }),
              });
            }
          : async () => {
              // Not read again here: the history was chosen for these settings.
              if (!this.asking) throw new SetupNeeded();
              const { loadModel } = await import("../llm/index");
              return loadModel(this.asking);
            });
      const opts: Parameters<typeof createMurmur>[0] = {
        retriever,
        model,
        ...(local ? LOCAL_SEARCH : {}),
      };
      if (this.options.instructions) opts.instructions = this.options.instructions;
      if (this.options.lang) opts.language = this.options.lang;
      return createMurmur(opts);
    })();
  }

  /**
   * Asks a question; `onText` receives the answer so far. Resolves to the finished turn.
   * With `again`, asks the question of that answer once more, from where it stands in the
   * conversation: the old answer stays until a new one can take its place.
   */
  async ask(
    question: string,
    onText: (text: string, turn: ChatTurn) => void,
    signal: AbortSignal,
    again?: ChatTurn,
  ): Promise<ChatTurn> {
    this.sync();
    const at = again ? this.turns.indexOf(again) : this.turns.length + 1;
    const before = this.turns.slice(0, Math.max(0, at - 1));
    const turn: ChatTurn = {
      id: newId(),
      role: "assistant",
      content: "",
      interrupted: true,
      about: this.about,
    };
    if (!again) this.turns.push({ id: newId(), role: "user", content: question }, turn);
    // Saved now too: a reload or a click on a source mid-answer keeps the question.
    this.persist();
    try {
      const mode = this.mode;
      const settings = await this.settings();
      if (!settings && (mode === "proxy" || mode === "visitor")) throw new SetupNeeded();
      const to = this.recipient(mode, settings);
      const history = this.history(before, to);
      turn.sentTo = [to];
      // Shows the load bar from the start, and shares the load with any preload under way. One
      // that failed starts over, and is followed to its end again.
      if (mode === "local") {
        if (this.local.status === "error") this.local = { status: "idle" };
        void this.warmUp();
      }
      if (this.engine?.mode !== mode) this.engine = { mode, murmur: this.createEngine(mode) };
      const engine = await this.engine.murmur.catch((error: unknown) => {
        this.engine = null;
        throw error;
      });
      this.asking = settings;
      const answer = await engine.ask(question, { history, signal });
      turn.passages = answer.passages.map(({ url, anchor, title, heading }) => ({
        url,
        anchor,
        title,
        heading,
      }));
      for await (const part of answer.textStream) {
        turn.content += part;
        onText(turn.content, turn);
      }
      const done = await answer.done;
      if (mode === "local") this.setLocal({ status: "ready" });
      turn.content = done.text;
      turn.cited = done.cited;
      // An answer the model could not end is not whole either: it says so, with "Try again".
      if (!signal.aborted && !done.truncated) delete turn.interrupted;
    } catch (error) {
      if (signal.aborted) {
        turn.cited = [];
      } else if (error instanceof SetupNeeded) {
        if (!again) this.turns = this.turns.slice(0, -2);
        throw error;
      } else {
        // Whoever started the load: the bar does not stay on what is over.
        if (error instanceof Error && error.name === "LocalModelError")
          this.setLocal({ status: "error" });
        turn.error = await this.describe(error);
        delete turn.interrupted;
      }
    } finally {
      this.persist();
    }
    const answered =
      !turn.error &&
      !signal.aborted &&
      turn.content.trim() &&
      // Cut again, and sooner: what was there says more.
      (!turn.interrupted || turn.content.length >= (again?.content.length ?? 0));
    if (again && (answered || !again.content.trim())) {
      this.turns = this.turns.map((old) => (old === again ? turn : old));
      this.persist();
    }
    return turn;
  }

  /** The kind of failure, as an i18n key, plus the provider's message. */
  private async describe(error: unknown): Promise<string> {
    if (error instanceof Error && error.name === "LocalModelError") {
      return `local-${(error as Error & { code?: string }).code ?? "load"}|${error.message}`;
    }
    try {
      const { describeError } = await import("../llm/index");
      const settings =
        this.mode === "custom" || this.mode === "local" ? null : await this.settings();
      const info = describeError(error, settings?.apiKey);
      return `${info.code}|${info.message}`;
    } catch {
      return `unknown|${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

/**
 * What tells apart two sites of one origin: on GitHub or GitLab Pages, the project, first in the
 * path. Anywhere else the origin is one site, and a click on a source, whatever its folder, stays
 * in the conversation.
 */
function projectOf({ hostname, pathname }: Location): string {
  if (!/\.(?:github|gitlab)\.io$/.test(hostname)) return "";
  return /^\/([^/]+)\//.exec(pathname)?.[1] ?? "";
}

/**
 * What a widget answers from: the page it is on, an index (its address, or its content when the
 * page hands it over), or the owner's own search.
 */
function sourceOf({ index, retriever }: WidgetOptions): string {
  if (retriever) return "retriever";
  if (!index) return "page";
  if (typeof index !== "string") {
    // Not `generatedAt`: the same documents indexed again are the same documents.
    return `data:${digest(JSON.stringify([index.docs, index.chunks]))}`;
  }
  try {
    return new URL(index, location.href).href;
  } catch {
    return index;
  }
}

/** A short name for a text (FNV-1a), to tell two of them apart; not a secret. */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `${(hash >>> 0).toString(36)}-${text.length.toString(36)}`;
}

/** Turns kept in the tab. */
const KEPT = 30;

const newId = (): string => Math.random().toString(36).slice(2, 12);

/**
 * One conversation out of three states of it: what is `stored` now, plus what this page added,
 * changed or removed (`mine`) since the state both started from (`base`). Whichever page writes
 * last, neither loses an exchange, and one that was cleared does not come back.
 */
function mergeTurns(base: ChatTurn[], mine: ChatTurn[], stored: ChatTurn[]): ChatTurn[] {
  // Turns saved before they had an id are told apart by what they say.
  const key = (turn: ChatTurn) => turn.id ?? `${turn.role}:${turn.content}`;
  const index = (turns: ChatTurn[]) => new Map(turns.map((turn) => [key(turn), turn]));
  const [was, have, there] = [index(base), index(mine), index(stored)];
  const same = (a: ChatTurn, b?: ChatTurn) => JSON.stringify(a) === JSON.stringify(b);

  const kept = stored.flatMap((turn) => {
    const before = was.get(key(turn));
    const own = have.get(key(turn));
    if (!own) return before ? [] : [turn];
    const changedHere = before && !same(own, before);
    return [changedHere || same(own, turn) ? own : turn];
  });
  const added = mine.filter((turn) => !was.has(key(turn)) && !there.has(key(turn)));
  return [...kept, ...added];
}

/** A conversation as this tab saved it; whatever does not look like one is left out. */
function savedTurns(saved: string | null): ChatTurn[] {
  let turns: unknown;
  try {
    turns = JSON.parse(saved ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(turns)) return [];
  const read: ChatTurn[] = turns.filter((turn: ChatTurn | null) => {
    if (turn?.role !== "user" && turn?.role !== "assistant") return false;
    if (typeof turn.content !== "string") return false;
    const { passages } = turn;
    if (passages === undefined) return true;
    return Array.isArray(passages) && passages.every((p) => typeof p?.url === "string");
  });
  // Every answer that ended has `cited` or `error`. One without either was cut by a reload,
  // under a version (up to 2.1.11) that did not write it down.
  return read.map((turn) =>
    turn.role === "assistant" && !turn.cited && !turn.error ? { ...turn, interrupted: true } : turn,
  );
}

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** False when localStorage refused the value (blocked, or full: see `ChatSession.choices`). */
function writeLocal(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Thrown when the visitor must pick a model before asking. */
export class SetupNeeded extends Error {
  constructor() {
    super("murmur: no model set up");
  }
}
