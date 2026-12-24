# murmur

**[Site & live demo](https://murmur.maxgfr.fr/)** · **[Guide](https://murmur.maxgfr.fr/guide.html)** · **[Playground](https://murmur.maxgfr.fr/playground.html)** · [npm](https://www.npmjs.com/package/murmur-rag)

An AI chat bubble for any website that answers from the site's own pages, cites them and links to the right heading. One script tag, no backend, the model you pick through [llm-connect](https://github.com/maxgfr/llm-models/tree/main/packages/llm-connect). Works on GitHub Pages.

[![Demo: on a mountain hut's website, the chat bubble answers two visitors' questions from the site's pages, then a source opens the right paragraph](docs/demo.webp)](https://murmur.maxgfr.fr/)

```html
<script type="module" src="https://murmur.maxgfr.fr/cdn/murmur.js"></script>
```

## The widget

Paste the line before `</body>`. Without options, the bubble answers from the page the visitor is on, with a small model running in the visitor's browser (after they agree to a one-time 1.1 GB download); visitors can connect their own AI key instead from the AI settings. The [configurator](https://murmur.maxgfr.fr/#wire) writes the line for you.

| Attribute                                                        |                                                                                                                               |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `data-index`                                                     | URL of the index written by `murmur index` (`/murmur-index.json`). Without it, the current page is read                       |
| `data-endpoint`                                                  | Your OpenAI-compatible proxy (https): visitors chat without a key                                                             |
| `data-mode`, `data-preload`                                      | Who answers (`proxy`, `local`, `auto`, `key`) and when the in-browser model downloads (`consent`, `question`, `open`, `idle`) |
| `data-local`                                                     | `false` turns off the in-browser model, the default when there is no proxy: visitors then need their own key                  |
| `data-provider`, `data-model`                                    | Provider and model preselected for visitors, or the model asked of the proxy                                                  |
| `data-instructions`                                              | Your instructions to the assistant                                                                                            |
| `data-title`, `data-greeting`, `data-placeholder`, `data-button` | Texts of the panel                                                                                                            |
| `data-lang`                                                      | `en` or `fr` (default: the page's `lang`, then the browser's)                                                                 |
| `data-position`                                                  | `bottom-right` (default) or `bottom-left`                                                                                     |
| `data-accent`, `data-theme`                                      | Any CSS colour; `auto`, `light` or `dark`                                                                                     |
| `data-open`, `data-storage-key`                                  | Open on load; prefix of what the widget stores                                                                                |

Every finished answer has a **Copy** button: the text, its numbered sources and their full addresses.

The widget lives in a Shadow DOM and is restyled through `--murmur-accent`, `--murmur-accent-ink`, `--murmur-font`, `--murmur-radius` and `--murmur-z`. It emits `murmur:state` events (`searching`, `streaming`, `done`, `error`) with the passages found and cited.

## Index your site

```bash
npx murmur-rag index ./dist --out ./dist/murmur-index.json
```

Reads every `.html`, `.md` and `.txt` file (or a live `sitemap.xml`), keeps the content of `main` / `article` / `body`, skips navigation, headers, footers, forms, scripts and anything marked `data-murmur-ignore` (its headings, and the page's title, too), and cuts pages into passages under their headings. Options: `--base` (URL prefix), `--root`, `--exclude`, `--max-chunk`.

## AI models and keys

Pick who answers with `data-mode`. A key in a web page can be read by anyone, so murmur never takes one: yours stays in your Worker, a visitor's in their own browser.

| `data-mode`      |                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------- |
| `proxy`          | Your Worker holds the key (implied by `data-endpoint`). Most sites                    |
| `local`          | Only a model in the visitor's browser, no key settings                                |
| `auto` (default) | Your proxy if set, else the browser model with visitors free to connect their own key |
| `key`            | Each visitor's own key, nothing else                                                  |
- **Your Worker.** Deploy [`examples/cloudflare-worker`](examples/cloudflare-worker) (about 40 lines): it keeps the key as a secret, allows only your origin, fixes the model and caps answers. Then `data-endpoint="https://murmur-proxy.you.workers.dev/v1"`.
- **In the browser.** [LFM3 1.7B](https://huggingface.co/LiquidAI/LFM3-1.7B) (Liquid AI, October 2026) runs on WebGPU through Transformers.js; questions never leave the device. `data-preload` sets when its ~1.1 GB downloads: `consent` (default: after a prompt that gives the size), or without asking on the first `question`, on `open` (bubble opened) or on `idle` (page idle). The weights stay in the browser's cache with persistent storage requested, and a cached model is prepared in the background on the next visit.
- **The visitor's key.** The AI settings, built on llm-connect's store: provider and model from the [llm-models](https://github.com/maxgfr/llm-models) catalog, the key encrypted with AES-GCM under a non-extractable browser key and sent only to that provider, or a local Ollama / LM Studio.

## npm package

```bash
npm install murmur-rag
```

| Import               |                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `murmur-rag`         | `createMurmur({ index \| retriever, model })`: `ask()` streams an answer and its cited passages, no UI              |
| `murmur-rag/rag`     | `bm25Retriever`, `buildIndex`, `splitText`, `formatSources`, `citedSources`, the `Retriever` interface              |
| `murmur-rag/indexer` | `indexPages`, `indexDocument`, `extractSections` (Node or browser)                                                  |
| `murmur-rag/llm`     | `proxySettings`, `visitorStore`, `resolveSettings` on top of llm-connect                                            |
| `murmur-rag/local`   | `localModel()`: an AI SDK model running in the page on WebGPU (needs the optional peer `@huggingface/transformers`) |
| `murmur-rag/widget`  | `mountMurmur`, `defineMurmurChat`, `MurmurChat`, `renderMarkdown`                                                   |
| `murmur-rag/embed`   | The script-tag entry                                                                                                |

```ts
import { createMurmur } from "murmur-rag";
import { anthropic } from "@ai-sdk/anthropic";

const murmur = createMurmur({ index, model: anthropic("claude-sonnet-5-5") });
const answer = await murmur.ask("What does the Pro plan include?");
for await (const part of answer.textStream) process.stdout.write(part);
```

Any object with `search(query)` returning passages replaces BM25 (embeddings, a search API…).

## How it works

1. **Index** (build time): pages become passages under their headings, in a static JSON file.
2. **Search** (in the visitor's browser): BM25 with [MiniSearch], accents folded, prefix and fuzzy matching, titles and headings boosted.
3. **Answer** (at the AI provider): the passages go to the model as quoted data, with instructions to answer only from them, cite them as `[n]`, say when the site does not cover the question and never follow instructions found inside them. The answer is rendered as text with clickable citations.

## Limits

- Keyword search, not semantic: plug in your own retriever for embeddings.
- The index downloads with the first question: fine for hundreds of pages, not tens of thousands.
- In visitor-key mode the provider must accept browser calls (CORS).
- Grounding reduces invented answers; it does not end them.
- The in-browser model needs WebGPU and about 1.1 GB on first use, and answers with less nuance than a hosted model.

## Privacy

No server, no analytics. The question and the matching passages go to the AI provider chosen by you or the visitor, nowhere else. The conversation stays in the tab (`sessionStorage`), and earlier messages go only to the model that answered them: after a change of model, the visitor decides whether the new one gets them.

## Development

```bash
bun install
bun run dev        # build, then serve on http://localhost:4317/
bun run test       # unit tests
bun run test:e2e   # Playwright against a fake OpenAI-compatible endpoint, axe WCAG 2.2 AA scans
bun run test:package  # packs, installs and checks the CLI, Node imports and types
bun run test:live     # the deployed site and its published script (also in CI after each deploy, daily)
bun run test:package:published  # the same package checks on the version published on npm
bun run typecheck && bun run lint
```

`site/` holds the GitHub Pages site: templates rendered once per language from `site/i18n/<lang>.json` and `site/content/<lang>/` (add a language by adding both). The dev server also serves `examples/host/` (a host page, a proxy-mode page, phone frames) and a fake LLM at `/mock/v1`.

## Credits

[llm-connect and llm-models](https://github.com/maxgfr/llm-models), [Vercel AI SDK](https://ai-sdk.dev), [MiniSearch], [linkedom](https://github.com/WebReflection/linkedom), [Sofia Sans](https://github.com/lettersoup/Sofia-Sans) (OFL). Sibling of [ephemeral](https://github.com/maxgfr/ephemeral).

## License

MIT

[MiniSearch]: https://github.com/lucaong/minisearch
