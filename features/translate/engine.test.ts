import type {
  LoadModelParams,
  RawCompletionParams,
  RawCompletionChunk,
  WllamaConfig,
  Wllama,
  Model,
} from "@wllama/wllama";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type CompletionOptions = RawCompletionParams & { onData: (chunk: RawCompletionChunk) => void };
type ModelLoadOptions = NonNullable<Parameters<Wllama["loadModelFromUrl"]>[1]>;
const mocks = vi.hoisted(() => ({
  cachedModels: vi.fn<() => Promise<Model[]>>(),
  loadCached: vi.fn(),
  load: vi.fn<(url: string, params: ModelLoadOptions) => Promise<void>>(),
  complete: vi.fn(),
  exit: vi.fn(),
  setCompat: vi.fn(),
  gpu: vi.fn(),
  construct: vi.fn<(paths: unknown, config?: WllamaConfig) => void>(),
}));
vi.mock("@wllama/wllama", () => ({
  ModelValidationStatus: { VALID: "valid", INVALID: "invalid", DELETED: "deleted" },
  ModelManager: class {
    getModels = mocks.cachedModels;
  },
  Wllama: class {
    constructor(paths: unknown, config?: WllamaConfig) {
      mocks.construct(paths, config);
    }
    loadModelFromUrl = mocks.load;
    loadModel = mocks.loadCached;
    createCompletion = mocks.complete;
    exit = mocks.exit;
    setCompat = mocks.setCompat;
  },
}));
vi.mock("wxt/browser", () => ({
  browser: { runtime: { getURL: (path: string) => `chrome-extension://test${path}` } },
}));

function chunk(text: string, finish: "stop" | "length" | null = "stop"): RawCompletionChunk {
  return {
    id: "test",
    object: "text_completion",
    created: 0,
    model: "test",
    choices: [{ text, index: 0, finish_reason: finish, logprobs: null }],
  };
}

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const options = () => ({ signal: new AbortController().signal, onProgress: vi.fn() });

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.gpu.mockResolvedValue({});
  vi.stubGlobal("navigator", { hardwareConcurrency: 4, gpu: { requestAdapter: mocks.gpu } });
  mocks.cachedModels.mockResolvedValue([]);
  mocks.loadCached.mockResolvedValue(undefined);
  mocks.load.mockResolvedValue(undefined);
  mocks.exit.mockResolvedValue(undefined);
  mocks.complete.mockImplementation(async (params: CompletionOptions) => {
    params.onData(chunk("翻訳結果"));
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("browserTranslationReadiness", () => {
  it("reports a missing model before download", async () => {
    const { browserTranslationReadiness } = await import("./engine");
    expect(await browserTranslationReadiness("0.8b")).toEqual({
      state: "missing",
      reason: "選択した翻訳モデルがこの端末にダウンロードされていません。",
    });
  });

  it("reports a valid cached model as ready", async () => {
    const { Model: CachedModel } =
      await vi.importActual<typeof import("@wllama/wllama")>("@wllama/wllama");
    const { ModelManager } = await import("@wllama/wllama");
    const cached = new CachedModel(
      new ModelManager(),
      "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_K_M.gguf",
    );
    cached.size = 100;
    cached.files = [
      {
        name: "cached.gguf",
        size: 100,
        metadata: { etag: "etag", originalSize: 100, originalURL: cached.url },
      },
    ];
    mocks.cachedModels.mockResolvedValue([cached]);
    const { browserTranslationReadiness } = await import("./engine");
    expect(await browserTranslationReadiness("0.8b")).toEqual({ state: "ready" });
  });

  it("reports an active model load as preparing with its progress", async () => {
    const finish = deferred();
    mocks.load.mockImplementationOnce(async (_url, params) => {
      params?.progressCallback?.({ loaded: 25, total: 100 });
      await finish.promise;
    });
    const { browserTranslationReadiness, prepareTranslation } = await import("./engine");
    const preparing = prepareTranslation("0.8b", options());
    await vi.waitFor(() => expect(mocks.load).toHaveBeenCalledOnce());
    expect(await browserTranslationReadiness("0.8b")).toEqual({
      state: "preparing",
      message: "翻訳モデルをダウンロードしています… 25%",
    });
    finish.resolve();
    await preparing;
    expect(await browserTranslationReadiness("0.8b")).toEqual({ state: "ready" });
  });
});

describe("translate", () => {
  it("prewarms only saved models and reuses them without downloading or generating text", async () => {
    const { Model: CachedModel } =
      await vi.importActual<typeof import("@wllama/wllama")>("@wllama/wllama");
    const { ModelManager } = await import("@wllama/wllama");
    const cached = new CachedModel(
      new ModelManager(),
      "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_K_M.gguf",
    );
    mocks.cachedModels.mockResolvedValue([cached]);
    const { prewarmTranslation, translate } = await import("./engine");
    await prewarmTranslation("0.8b", options());
    expect(mocks.loadCached).toHaveBeenCalledWith(
      cached,
      expect.objectContaining({ warmup: true }),
    );
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
    await translate("ready", "ja", "0.8b", options());
    expect(mocks.loadCached).toHaveBeenCalledOnce();
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("leaves the loaded model intact when a saved model is absent", async () => {
    const { prewarmTranslation, translate } = await import("./engine");
    await translate("first", "ja", "0.8b", options());
    await prewarmTranslation("2b", options());
    await translate("next", "ja", "0.8b", options());
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.loadCached).not.toHaveBeenCalled();
    expect(mocks.exit).not.toHaveBeenCalled();
  });

  it("permits normal translation after a saved model fails to prewarm", async () => {
    const { Model: CachedModel } =
      await vi.importActual<typeof import("@wllama/wllama")>("@wllama/wllama");
    const { ModelManager } = await import("@wllama/wllama");
    const cached = new CachedModel(
      new ModelManager(),
      "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_K_M.gguf",
    );
    mocks.cachedModels.mockResolvedValue([cached]);
    mocks.loadCached.mockRejectedValue(new Error("cache deleted"));
    const { prewarmTranslation, translate } = await import("./engine");
    await expect(prewarmTranslation("0.8b", options())).rejects.toThrow("cache deleted");
    expect(mocks.load).not.toHaveBeenCalled();
    expect(await translate("retry", "ja", "0.8b", options())).toMatchObject({ text: "翻訳結果" });
  });

  it.each([true, false])("reuses prompt KV only for CPU (GPU: %s)", async (gpu) => {
    const { translate } = await import("./engine");
    mocks.gpu.mockResolvedValue(gpu ? {} : null);
    await translate("prefix cache", "ja", "2b", options());
    expect(mocks.complete).toHaveBeenCalledWith(expect.objectContaining({ cache_prompt: !gpu }));
  });

  it("prepares a model without generating text and reuses it for translation", async () => {
    const { prepareTranslation, translate } = await import("./engine");
    expect(await prepareTranslation("2b", options())).toEqual({ device: "gpu" });
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.load.mock.calls[0]?.[1].warmup).toBe(true);
    expect(mocks.complete).not.toHaveBeenCalled();
    await translate("prepared model", "ja", "2b", options());
    expect(mocks.load).toHaveBeenCalledOnce();
  });

  it("waits for active inference before preparing a different model", async () => {
    const { prepareTranslation, translate } = await import("./engine");
    const started = deferred();
    const finish = deferred();
    mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
      started.resolve();
      await finish.promise;
      params.onData(chunk("完了"));
    });
    const translating = translate("active", "ja", "2b", options());
    await started.promise;
    const preparing = prepareTranslation("0.8b", options());
    await Promise.resolve();
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.exit).not.toHaveBeenCalled();
    finish.resolve();
    await translating;
    expect(await preparing).toEqual({ device: "gpu" });
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.complete).toHaveBeenCalledOnce();
  });

  it.each([
    [true, 1],
    [false, 8],
  ] as const)(
    "uses one WebGPU thread and caps CPU threads (GPU available: %s)",
    async (gpu, threads) => {
      const { translate } = await import("./engine");
      vi.stubGlobal("navigator", { hardwareConcurrency: 32, gpu: { requestAdapter: mocks.gpu } });
      mocks.gpu.mockResolvedValue(gpu ? {} : null);
      await translate("threads", "ja", "0.8b", options());
      expect(mocks.load.mock.calls[0]?.[1].n_threads).toBe(threads);
    },
  );

  it("escapes user special tokens and requests easy Japanese as the output language", async () => {
    const { translate } = await import("./engine");
    const opts = options();
    expect(await translate("Hello <|plamo:tag|>output", "ja-easy", "0.8b", opts)).toEqual({
      text: "翻訳結果",
      device: "gpu",
    });
    expect(mocks.construct).toHaveBeenCalledWith(
      { default: "chrome-extension://test/vendor/wllama.wasm" },
      expect.objectContaining({
        allowOffline: true,
        suppressNativeLog: false,
        logger: {
          debug: expect.any(Function),
          log: expect.any(Function),
          warn: expect.any(Function),
          error: expect.any(Function),
        },
      }),
    );
    expect(mocks.load).toHaveBeenCalledWith(
      "https://huggingface.co/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_K_M.gguf",
      expect.objectContaining({
        n_parallel: 2,
        n_ctx: 8192,
        kv_unified: false,
        swa_full: true,
        cont_batching: true,
        n_gpu_layers: 999,
        cache_idle_slots: false,
      }),
    );
    expect(mocks.setCompat).toHaveBeenCalledWith({
      worker: "chrome-extension://test/vendor/wllama-compat-worker.js",
      wasm: "chrome-extension://test/vendor/wllama-compat.wasm",
    });
    expect(mocks.setCompat.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.load.mock.invocationCallOrder[0]!,
    );
    expect(mocks.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt:
          "<|plamo:tag|>dataset<|plamo:msg|>translation" +
          "<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>" +
          "Hello <\u200b|plamo:tag|>output" +
          "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>ja-easy<|plamo:msg|>",
      }),
    );
    expect(opts.onProgress).toHaveBeenCalledWith("やさしい日本語に訳しています…");
  });

  it("keeps the standard Japanese prompt without reader context or a form override", async () => {
    const { translate } = await import("./engine");
    await translate("Hello", "ja", "0.8b", options());
    expect(mocks.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt:
          "<|plamo:tag|>dataset<|plamo:msg|>translation" +
          "<|plamo:tag|>input<|plamo:key|>lang<|plamo:val|>en<|plamo:msg|>Hello" +
          "<|plamo:tag|>output<|plamo:key|>lang<|plamo:val|>ja<|plamo:msg|>",
      }),
    );
  });

  it("serializes requests, reuses the selected model, and unloads before switching", async () => {
    const { translate } = await import("./engine");
    const started = deferred();
    const finish = deferred();
    mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
      started.resolve();
      await finish.promise;
      params.onData(chunk("最初"));
    });
    const first = translate("first", "ja", "2b", options());
    await started.promise;
    const second = translate("second", "ja", "2b", options());
    const third = translate("third", "ja", "0.8b", options());
    await Promise.resolve();
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    finish.resolve();
    await Promise.all([first, second, third]);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.exit).toHaveBeenCalledTimes(1);
    expect(mocks.exit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.load.mock.invocationCallOrder[1]!,
    );
  });

  it("releases failed GPU resources and falls back to CPU without changing model", async () => {
    const { translate } = await import("./engine");
    vi.stubGlobal("navigator", { hardwareConcurrency: 32, gpu: { requestAdapter: mocks.gpu } });
    mocks.load.mockImplementationOnce(async () => {
      mocks.construct.mock.calls
        .at(-1)?.[1]
        ?.logger?.error("ggml_webgpu: Failed to get a device: unavailable");
      throw new Error("GPU unavailable");
    });
    const opts = options();
    expect(await translate("Hello", "ja", "2b", opts)).toEqual({
      text: "翻訳結果",
      device: "cpu",
    });
    expect(opts.onProgress).toHaveBeenCalledWith("翻訳の準備を続けています…");
    expect(
      mocks.load.mock.calls.map(([url, params]: [string, LoadModelParams]) => [
        url,
        params.n_gpu_layers,
        params.n_threads,
      ]),
    ).toEqual([
      [expect.stringContaining("plamo-3-translate-2b-"), 999, 1],
      [expect.stringContaining("plamo-3-translate-2b-"), 0, 8],
    ]);
    expect(mocks.exit.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.load.mock.invocationCallOrder[1]!,
    );
  });

  it("uses CPU directly when WebGPU is unavailable", async () => {
    const { translate } = await import("./engine");
    mocks.gpu.mockResolvedValue(null);
    expect((await translate("Hello", "ja", "0.8b", options())).device).toBe("cpu");
    expect(mocks.load).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ n_gpu_layers: 0 }),
    );
  });

  it.each([
    [["llama_model_load: offloaded 0/33 layers to GPU"], "cpu"],
    [["ggml_webgpu: Failed to get an adapter: unavailable"], "cpu"],
    [["ggml_webgpu: Failed to get a device: unavailable"], "cpu"],
    [["llama_model_load: offloaded 33/33 layers to GPU"], "gpu"],
    [["llama_model_load: using device WebGPU0 (browser GPU) (0) - 1024 MiB free"], "gpu"],
    [
      [
        "ggml_webgpu: Failed to get a device: unavailable",
        "llama_model_load: offloaded 33/33 layers to GPU",
      ],
      "gpu",
    ],
    [
      [
        "llama_model_load: offloaded 33/33 layers to GPU",
        "ggml_webgpu: Failed to get a device: unavailable",
      ],
      "gpu",
    ],
    [
      [
        "llama_model_load: offloaded 0/33 layers to GPU",
        "llama_model_load: using device WebGPU0 (browser GPU) (0) - 1024 MiB free",
      ],
      "cpu",
    ],
    [["unrecognized native log"], "gpu"],
  ] as const)("reports the loaded device from native logs %j", async (logs, device) => {
    const { translate } = await import("./engine");
    mocks.load.mockImplementationOnce(async () => {
      const logger = mocks.construct.mock.calls.at(-1)?.[1]?.logger;
      for (const log of logs) logger?.debug(log);
    });
    const opts = options();
    expect(await translate("Hello", "ja", "2b", opts)).toEqual({ text: "翻訳結果", device });
    expect(opts.onProgress).toHaveBeenCalledWith("日本語に訳しています…");
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.exit).not.toHaveBeenCalled();
  });

  it("shows model preparation and download progress without hardware or model IDs", async () => {
    const { translate } = await import("./engine");
    mocks.load.mockImplementationOnce(async (_url, params) => {
      params.progressCallback?.({ loaded: 32, total: 100 });
    });
    const opts = options();
    await translate("Hello", "ja", "2b", opts);
    expect(opts.onProgress.mock.calls.map(([message]) => message)).toEqual([
      "翻訳の順番を待っています…",
      "翻訳の準備をしています…",
      "翻訳モデルをダウンロードしています… 32%",
      "日本語に訳しています…",
    ]);
  });

  it("rejects queued cancellation promptly and leaves subsequent work usable", async () => {
    const { translate } = await import("./engine");
    const started = deferred();
    const finish = deferred();
    mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
      started.resolve();
      await finish.promise;
      params.onData(chunk("最初"));
    });
    const first = translate("first", "ja", "2b", options());
    await started.promise;
    const controller = new AbortController();
    const cancelled = translate("cancelled", "ja", "0.8b", {
      ...options(),
      signal: controller.signal,
    });
    const rejected = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    const last = translate("last", "ja", "2b", options());
    finish.resolve();
    await Promise.all([first, last]);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.complete).toHaveBeenCalledTimes(2);
  });

  it("checks cancellation after model loading and does not start inference", async () => {
    const { translate } = await import("./engine");
    const controller = new AbortController();
    mocks.load.mockImplementationOnce(async () => controller.abort());
    await expect(
      translate("Hello", "ja", "2b", { ...options(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await translate("next", "ja", "2b", options());
    expect(mocks.exit).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it("checks cancellation in token callbacks and permits the next request", async () => {
    const { translate } = await import("./engine");
    const controller = new AbortController();
    mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
      controller.abort();
      params.onData(chunk("途中", null));
    });
    await expect(
      translate("Hello", "ja", "2b", { ...options(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await translate("next", "ja", "2b", options())).toEqual({
      text: "翻訳結果",
      device: "gpu",
    });
  });

  it.each([
    ["", "stop"],
    ["途中", "length"],
    ["途中", null],
  ] as const)(
    "rejects empty or unfinished completion (%s, %s) without breaking the queue",
    async (text, finish) => {
      const { translate } = await import("./engine");
      mocks.complete.mockImplementationOnce(async (params: CompletionOptions) =>
        params.onData(chunk(text, finish)),
      );
      await expect(translate("Hello", "ja", "2b", options())).rejects.toThrow();
      expect((await translate("next", "ja", "2b", options())).text).toBe("翻訳結果");
    },
  );
});

it("streams cumulative text and reuses only a successful result for the exact model and target", async () => {
  const { translate } = await import("./engine");
  const onText = vi.fn();
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    params.onData(chunk("最初", null));
    params.onData(chunk("と最後"));
  });
  expect((await translate("Cached source", "ja", "2b", { ...options(), onText })).text).toBe(
    "最初と最後",
  );
  expect(onText.mock.calls.map(([text]) => text)).toEqual(["最初", "最初と最後"]);
  expect((await translate("Cached source", "ja", "2b", options())).text).toBe("最初と最後");
  expect(mocks.complete).toHaveBeenCalledOnce();
  await translate("Cached source", "ja-easy", "2b", options());
  await translate("Cached source", "ja", "0.8b", options());
  expect(mocks.complete).toHaveBeenCalledTimes(3);
});

it("retries the same source after a failed or aborted completion", async () => {
  const { translate } = await import("./engine");
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) =>
    params.onData(chunk("途中", "length")),
  );
  await expect(translate("Retry source", "ja", "2b", options())).rejects.toThrow();
  await translate("Retry source", "ja", "2b", options());
  expect(mocks.complete).toHaveBeenCalledTimes(2);
  const controller = new AbortController();
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    controller.abort();
    params.onData(chunk("途中"));
  });
  await expect(
    translate("Aborted source", "ja", "2b", { ...options(), signal: controller.signal }),
  ).rejects.toThrow();
  await translate("Aborted source", "ja", "2b", options());
  expect(mocks.complete).toHaveBeenCalledTimes(4);
});

it("starts one cold GPU chunk, then continuously refills two slots before switching", async () => {
  const { translate } = await import("./engine");
  const finish: (() => void)[] = [];
  let active = 0;
  let peak = 0;
  mocks.complete.mockImplementation(async (params: CompletionOptions) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise<void>((resolve) => {
      finish.push(resolve);
    });
    params.onData(chunk("完了"));
    active -= 1;
  });
  mocks.exit.mockImplementation(async () => {
    expect(active).toBe(0);
  });
  const tasks = [
    translate("chunk-a", "ja", "2b", options()),
    translate("chunk-b", "ja", "2b", options()),
    translate("chunk-c", "ja", "2b", options()),
    translate("chunk-d", "ja", "2b", options()),
    translate("other model", "ja", "0.8b", options()),
  ];
  await vi.waitFor(() => expect(finish).toHaveLength(2));
  expect(mocks.load).toHaveBeenCalledTimes(1);
  expect(active).toBe(2);
  finish[0]?.();
  await vi.waitFor(() => expect(finish).toHaveLength(3));
  expect(active).toBe(2);
  finish[1]?.();
  await vi.waitFor(() => expect(finish).toHaveLength(4));
  expect(active).toBe(2);
  expect(mocks.exit).not.toHaveBeenCalled();
  finish[2]?.();
  await tasks[2];
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(finish).toHaveLength(4);
  expect(active).toBe(1);
  expect(mocks.exit).not.toHaveBeenCalled();
  finish[3]?.();
  await vi.waitFor(() => expect(finish).toHaveLength(5));
  expect(mocks.exit).toHaveBeenCalledTimes(1);
  finish[4]?.();
  await Promise.all(tasks);
  expect(peak).toBe(2);
});

it.each(["0.8b", "2b"] as const)(
  "keeps CPU %s inference serial within one context budget",
  async (model) => {
    const { translate } = await import("./engine");
    mocks.gpu.mockResolvedValue(null);
    const finish: (() => void)[] = [];
    mocks.complete.mockImplementation(async (params: CompletionOptions) => {
      await new Promise<void>((resolve) => {
        finish.push(resolve);
      });
      params.onData(chunk("完了"));
    });
    const first = translate("first serial", "ja", model, options());
    const second = translate("second serial", "ja", model, options());
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    expect(mocks.load).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        n_parallel: 1,
        n_ctx: 4096,
        n_gpu_layers: 0,
        swa_full: true,
      }),
    );
    finish[0]?.();
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    finish[1]?.();
    await Promise.all([first, second]);
  },
);

it("cancels one GPU chunk without interrupting the other chunk or unloading its model", async () => {
  const { translate } = await import("./engine");
  await translate("warm GPU", "ja", "2b", options());
  const finish: (() => void)[] = [];
  mocks.complete.mockImplementation(async (params: CompletionOptions) => {
    await new Promise<void>((resolve, reject) => {
      finish.push(resolve);
      params.abortSignal?.addEventListener("abort", () => reject(params.abortSignal?.reason), {
        once: true,
      });
    });
    params.onData(chunk("完了"));
  });
  const controller = new AbortController();
  const first = translate("cancel GPU", "ja", "2b", { ...options(), signal: controller.signal });
  const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
  const second = translate("keep GPU", "ja", "2b", options());
  await vi.waitFor(() => expect(finish).toHaveLength(2));
  controller.abort();
  await rejected;
  finish[1]?.();
  expect((await second).text).toBe("完了");
  expect(mocks.exit).not.toHaveBeenCalled();
  const next = translate("next GPU", "ja", "2b", options());
  await vi.waitFor(() => expect(finish).toHaveLength(3));
  finish[2]?.();
  await next;
  expect(mocks.load).toHaveBeenCalledTimes(1);
});

it("returns cached results while inference is busy and still rejects aborted callers", async () => {
  const { translate } = await import("./engine");
  await translate("cached", "ja", "2b", options());
  const started = deferred();
  const finish = deferred();
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    started.resolve();
    await finish.promise;
    params.onData(chunk("busy result"));
  });
  const busy = translate("busy", "ja", "0.8b", options());
  await started.promise;
  const opts = options();
  expect((await translate("cached", "ja", "2b", opts)).text).toBe("翻訳結果");
  expect(opts.onProgress).not.toHaveBeenCalled();
  const controller = new AbortController();
  controller.abort();
  await expect(
    translate("cached", "ja", "2b", { ...options(), signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  finish.resolve();
  await busy;
});

it("shares inference and replays progress and partial text to a late subscriber", async () => {
  const { translate } = await import("./engine");
  const started = deferred();
  const finish = deferred();
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    params.onData(chunk("最初", null));
    started.resolve();
    await finish.promise;
    params.onData(chunk("と最後"));
  });
  const firstOptions = { ...options(), onText: vi.fn() };
  const first = translate("shared", "ja", "2b", firstOptions);
  await started.promise;
  const secondOptions = { ...options(), onText: vi.fn() };
  const second = translate("shared", "ja", "2b", secondOptions);
  expect(secondOptions.onProgress).toHaveBeenCalledWith("日本語に訳しています…");
  expect(secondOptions.onText).toHaveBeenCalledWith("最初");
  finish.resolve();
  expect(await first).toEqual(await second);
  expect(firstOptions.onText.mock.calls).toEqual(secondOptions.onText.mock.calls);
  expect(mocks.complete).toHaveBeenCalledOnce();
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("ranks shared queued work by the nearest subscriber's current viewport distance", async () => {
  const { translate } = await import("./engine");
  mocks.gpu.mockResolvedValue(null);
  const started = deferred();
  const finish = deferred();
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    started.resolve();
    await finish.promise;
    params.onData(chunk("先頭"));
  });
  const blocker = translate("blocker", "ja", "2b", options());
  await started.promise;
  let distance = 100;
  const shared = translate("shared", "ja", "2b", { ...options(), viewportDistance: () => 500 });
  const other = translate("other", "ja", "2b", { ...options(), viewportDistance: () => 20 });
  const subscriber = translate("shared", "ja", "2b", {
    ...options(),
    viewportDistance: () => distance,
  });
  distance = 0;
  finish.resolve();
  await Promise.all([blocker, shared, other, subscriber]);
  expect(mocks.complete).toHaveBeenCalledTimes(3);
  expect(mocks.complete.mock.calls[1]?.[0].prompt).toContain("shared");
  expect(mocks.complete.mock.calls[2]?.[0].prompt).toContain("other");
});

it("keeps a shared inference running when one subscriber cancels", async () => {
  const { translate } = await import("./engine");
  const started = deferred();
  const finish = deferred();
  let inferenceSignal: AbortSignal | undefined;
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    inferenceSignal = params.abortSignal;
    started.resolve();
    await finish.promise;
    params.onData(chunk("完了"));
  });
  const controller = new AbortController();
  const cancelledOptions = { ...options(), signal: controller.signal, onText: vi.fn() };
  const cancelled = translate("shared", "ja", "2b", cancelledOptions);
  const rejected = expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
  const kept = translate("shared", "ja", "2b", options());
  await started.promise;
  controller.abort();
  await rejected;
  expect(inferenceSignal?.aborted).toBe(false);
  finish.resolve();
  expect((await kept).text).toBe("完了");
  expect(cancelledOptions.onText).not.toHaveBeenCalled();
  expect(mocks.complete).toHaveBeenCalledOnce();
});

it("aborts inference after the last subscriber cancels and shares an immediate retry", async () => {
  const { translate } = await import("./engine");
  const started = deferred();
  const finish = deferred();
  const retried = deferred();
  const finishRetry = deferred();
  let inferenceSignal: AbortSignal | undefined;
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    inferenceSignal = params.abortSignal;
    started.resolve();
    await finish.promise;
    params.onData(chunk("キャンセル済み"));
  });
  mocks.complete.mockImplementationOnce(async (params: CompletionOptions) => {
    retried.resolve();
    await finishRetry.promise;
    params.onData(chunk("再試行"));
  });
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = translate("retry", "ja", "2b", { ...options(), signal: firstController.signal });
  const second = translate("retry", "ja", "2b", { ...options(), signal: secondController.signal });
  const firstRejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
  const secondRejected = expect(second).rejects.toMatchObject({ name: "AbortError" });
  await started.promise;
  firstController.abort();
  expect(inferenceSignal?.aborted).toBe(false);
  secondController.abort();
  expect(inferenceSignal?.aborted).toBe(true);
  const retry = translate("retry", "ja", "2b", options());
  await Promise.all([firstRejected, secondRejected]);
  finish.resolve();
  await retried.promise;
  const duplicateRetry = translate("retry", "ja", "2b", options());
  finishRetry.resolve();
  expect((await retry).text).toBe("再試行");
  expect(await duplicateRetry).toEqual(await retry);
  expect(mocks.complete).toHaveBeenCalledTimes(2);
});

describe("Chromium built-in translation", () => {
  const stubTranslator = (translate = vi.fn(async () => " Chromeの訳 ")) => {
    const api = {
      availability: vi.fn(async () => "available"),
      create: vi.fn(async () => ({ translate })),
    };
    vi.stubGlobal("Translator", api);
    return { api, translate };
  };

  it("uses an available Chromium translator before PLaMo and caches the result", async () => {
    const { api, translate: chromiumTranslate } = stubTranslator();
    const { translate } = await import("./engine");
    expect(await translate("Hello", "ja", "0.8b", options())).toEqual({
      text: "Chromeの訳",
      provider: "chrome",
      device: "unknown",
    });
    expect(api.create).toHaveBeenCalledOnce();
    expect(chromiumTranslate).toHaveBeenCalledWith(
      "Hello",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
    expect((await translate("Hello", "ja", "0.8b", options())).text).toBe("Chromeの訳");
    expect(chromiumTranslate).toHaveBeenCalledOnce();
  });

  it("reports readiness without requiring a downloaded PLaMo model", async () => {
    stubTranslator();
    const { browserTranslationReadiness } = await import("./engine");
    expect(await browserTranslationReadiness("0.8b")).toEqual({ state: "ready" });
    expect(mocks.cachedModels).not.toHaveBeenCalled();
    expect(await browserTranslationReadiness("0.8b", "ja-easy")).toEqual({
      state: "missing",
      reason: "選択した翻訳モデルがこの端末にダウンロードされていません。",
    });
  });

  it("falls back to PLaMo when Chromium translation is downloadable or easy Japanese is requested", async () => {
    const { api, translate: chromiumTranslate } = stubTranslator();
    api.availability.mockResolvedValueOnce("downloadable");
    const { translate } = await import("./engine");
    expect((await translate("Hello", "ja", "0.8b", options())).device).toBe("gpu");
    expect((await translate("Hello", "ja-easy", "0.8b", options())).device).toBe("gpu");
    expect(chromiumTranslate).not.toHaveBeenCalled();
    expect(mocks.complete).toHaveBeenCalledTimes(2);
  });
});
