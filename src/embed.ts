import type { WidgetOptions } from "./widget/index";
import { mountMurmur } from "./widget/index";

/**
 * The one-line embed: reads the options from the script tag's data attributes and adds the
 * widget. `<script type="module" src=".../murmur.js" data-index="/murmur-index.json"></script>`
 */
export function optionsFromDataset(data: DOMStringMap, base: string): WidgetOptions {
  const o: WidgetOptions = {};
  if (data.index) o.index = new URL(data.index, base).href;
  const llm: NonNullable<WidgetOptions["llm"]> = {};
  if (data.provider) llm.provider = data.provider;
  if (data.model) llm.model = data.model;
  if (data.endpoint) llm.endpoint = data.endpoint;
  // A key in the page can be read by anyone: data-api-key (murmur 1.3) is refused, not used.
  if (data.apiKey && typeof console !== "undefined")
    console.error(
      'murmur: data-api-key is ignored: a key in the page can be read by anyone. Keep it in a Worker (data-endpoint), run the model in the browser (data-mode="local"), or let visitors use their own key.',
    );
  if (Object.keys(llm).length) o.llm = llm;
  if (data.instructions) o.instructions = data.instructions;
  if (data.lang) o.lang = data.lang;
  const messages: NonNullable<WidgetOptions["messages"]> = {};
  if (data.title) messages.title = data.title;
  if (data.greeting) messages.greeting = data.greeting;
  if (data.placeholder) messages.placeholder = data.placeholder;
  if (data.button) messages.open = data.button;
  if (Object.keys(messages).length) o.messages = messages;
  if (data.position === "bottom-left" || data.position === "bottom-right")
    o.position = data.position;
  if (data.theme === "light" || data.theme === "dark" || data.theme === "auto")
    o.theme = data.theme;
  if (data.accent) o.accent = data.accent;
  if (data.catalog) o.catalogUrl = new URL(data.catalog, base).href;
  if (data.storageKey) o.storageKey = data.storageKey;
  if (data.open === "true") o.open = true;
  if (data.local === "false") o.local = false;
  if (data.mode === "auto" || data.mode === "proxy" || data.mode === "local" || data.mode === "key")
    o.mode = data.mode;
  if (
    data.preload === "question" ||
    data.preload === "open" ||
    data.preload === "idle" ||
    data.preload === "consent"
  )
    o.preload = data.preload;
  return o;
}

/** Where the script was first published: it redirects here, so its tag does not name `self`. */
const FIRST_ADDRESS = "https://maxgfr.github.io/murmur/cdn/murmur.js";

function start(): void {
  const self = import.meta.url;
  const tag = [...document.querySelectorAll<HTMLScriptElement>("script[src]")].find(
    (s) => (s.src === self || s.src === FIRST_ADDRESS) && !s.dataset.murmurReady,
  );
  if (tag) tag.dataset.murmurReady = "true";
  const options = optionsFromDataset(tag?.dataset ?? {}, location.href);
  options.catalogUrl ??= new URL("./models.json", self).href;
  mountMurmur(options);
}

if (typeof document !== "undefined" && !document.querySelector("murmur-chat:not([inline])")) {
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
