import { afterAll, expect, mock, test } from "bun:test";

// A stand-in for Transformers.js: nothing is downloaded, and what the generator is asked is counted.
let generations = 0;
let words = 0;
let heard = { token_callback_function: (_: bigint[]) => {} };
let loaded: () => void = () => {};
const loading = new Promise<void>((resolve) => {
  loaded = resolve;
});
mock.module("@huggingface/transformers", () => ({
  pipeline: async () => {
    await loading;
    return Object.assign(
      async () => {
        generations++;
        for (let i = 0; i < words; i++) heard.token_callback_function([1n]);
      },
      { tokenizer: {} },
    );
  },
  TextStreamer: class {
    constructor(_: unknown, options: typeof heard) {
      heard = options;
    }
  },
  InterruptableStoppingCriteria: class {
    interrupted = false;
    interrupt() {
      this.interrupted = true;
    }
  },
  StoppingCriteriaList: class {
    push() {}
  },
}));

const { localModel } = await import("../src/local/index");
const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, "navigator");
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { gpu: { requestAdapter: async () => ({}) } },
});
afterAll(() => {
  if (navigatorBefore) Object.defineProperty(globalThis, "navigator", navigatorBefore);
});

const spec = { id: "test/stop", dtype: "q4f16", name: "Test", sizeMB: 1 };
const question = [{ role: "user" as const, content: [{ type: "text" as const, text: "x" }] }];

async function parts(stream: ReadableStream<{ type: string }>): Promise<string[]> {
  const types: string[] = [];
  for await (const part of stream) types.push(part.type);
  return types;
}

test("Stop while the model downloads: the GPU never starts on that answer", async () => {
  const stop = new AbortController();
  const { stream } = await localModel({ spec }).doStream({
    prompt: question,
    abortSignal: stop.signal,
  });
  stop.abort();
  loaded();
  expect((await parts(stream)).at(-1)).toBe("finish");
  expect(generations).toBe(0);

  const next = await localModel({ spec }).doStream({ prompt: question });
  await parts(next.stream);
  expect(generations).toBe(1);
});

test("an answer as long as it may be says that it was cut", async () => {
  loaded();
  const reason = async () => {
    const model = localModel({ spec, maxNewTokens: 3 });
    return (await model.doGenerate({ prompt: question })).finishReason.unified;
  };
  words = 2;
  expect(await reason()).toBe("stop");
  words = 3;
  expect(await reason()).toBe("length");
});
