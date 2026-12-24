import { afterAll, expect, mock, test } from "bun:test";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { installBrowserGlobals } from "./stubs";

// A stand-in for Transformers.js: nothing is downloaded, and what the generator is asked is counted.
let generations = 0;
let words = 0;
let says = "";
let broken = false;
let heard = { token_callback_function: (_: bigint[]) => {}, callback_function: (_: string) => {} };
let loaded: () => void = () => {};
const loading = new Promise<void>((resolve) => {
  loaded = resolve;
});
mock.module("@huggingface/transformers", () => ({
  pipeline: async (
    _task: string,
    _id: string,
    { progress_callback }: { progress_callback: (info: object) => void },
  ) => {
    if (broken) {
      progress_callback({ status: "progress_total", loaded: 1, total: 2, progress: 50 });
      throw new Error("the network went");
    }
    await loading;
    return Object.assign(
      async () => {
        generations++;
        for (let i = 0; i < words; i++) heard.token_callback_function([1n]);
        if (says) heard.callback_function(says);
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
const { ChatSession } = await import("../src/widget/session");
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

test("what was asked on the device stays there when a hosted model takes over", async () => {
  installBrowserGlobals();
  loaded();
  says = "Perhaps.";
  const signal = new AbortController().signal;
  const retriever = { search: async () => [] };
  const onDevice = new ChatSession({ retriever, local: spec });
  expect((await onDevice.ask("am I ill?", () => {}, signal)).content).toBe("Perhaps.");
  says = "";

  const hosted = new MockLanguageModelV4({
    doStream: async () => ({ stream: convertArrayToReadableStream([]) }),
  });
  const session = new ChatSession({ retriever, model: hosted });
  expect(session.turns).toHaveLength(2);
  await session.ask("opening hours?", () => {}, signal);
  expect(JSON.stringify(hosted.doStreamCalls[0]?.prompt)).toContain("opening hours?");
  expect(JSON.stringify(hosted.doStreamCalls[0]?.prompt)).not.toMatch(/ill\?|Perhaps/);
});

test("a download that fails, or is tried again and left to end alone, leaves the bar", async () => {
  installBrowserGlobals();
  loaded();
  broken = true;
  const retriever = { search: async () => [] };
  const session = new ChatSession({ retriever, local: { ...spec, id: "test/retry" } });
  const stop = new AbortController();
  const ask = () => session.ask("open?", () => {}, stop.signal);
  for (let i = 0; i < 2; i++) {
    expect((await ask()).error).toStartWith("local-load");
    await Bun.sleep(5);
    expect(session.localState.status).toBe("error");
  }
  broken = false;
  stop.abort();
  await ask();
  await Bun.sleep(5);
  expect(session.localState.status).toBe("ready");
});
