import { beforeEach, expect, it, vi } from "vite-plus/test";
import { translateBatch } from "./batch";
import type { TranslationOptions } from "./shared";

const mocks = vi.hoisted(() => ({ translate: vi.fn(), ollama: vi.fn() }));
vi.mock("./engine", () => ({ translate: mocks.translate }));
vi.mock("./ollama", () => ({ translateWithOllama: mocks.ollama }));
const browserProvider = { kind: "browser", model: "0.8b" } as const;
const options = (): TranslationOptions => ({
  signal: new AbortController().signal,
  onProgress: vi.fn(),
  onText: vi.fn(),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.translate.mockResolvedValue({ text: "単独訳", device: "gpu" });
});

it("translates newline-joined texts once, streams the combined text, and keeps order", async () => {
  const opts = options();
  mocks.translate.mockImplementationOnce(async (_text, _target, _model, given) => {
    given.onText?.("未確定");
    return { text: "第12章\n価格は1,000円", device: "gpu" };
  });
  expect(await translateBatch(["Chapter 12", "Price 1,000"], "ja", browserProvider, opts)).toEqual({
    texts: ["第12章", "価格は1,000円"],
    device: "gpu",
  });
  expect(mocks.translate).toHaveBeenCalledExactlyOnceWith(
    "Chapter 12\nPrice 1,000",
    "ja",
    "0.8b",
    expect.objectContaining({ onText: expect.any(Function) }),
  );
  expect(opts.onText).toHaveBeenCalledWith("未確定");
});

it.each([
  "価格12",
  "価格12\n設定\n余分",
  "\n設定",
  "価格13\n設定",
  "価格\n設定",
  "1. 価格12\n2. 設定",
])("falls back for every label when the batch response is unsafe: %s", async (output) => {
  mocks.translate.mockResolvedValueOnce({ text: output, device: "gpu" });
  const result = await translateBatch(["Price 12", "Settings"], "ja", browserProvider, options());
  expect(result).toEqual({ texts: ["単独訳", "単独訳"], device: "gpu" });
  expect(mocks.translate.mock.calls.map(([text]) => text)).toEqual([
    "Price 12\nSettings",
    "Price 12",
    "Settings",
  ]);
});

it("does not retry a cancelled batch as individual translations", async () => {
  const controller = new AbortController();
  mocks.translate.mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await expect(
    translateBatch(["One", "Two"], "ja", browserProvider, {
      ...options(),
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(mocks.translate).toHaveBeenCalledOnce();
});

it("uses individual Ollama requests without leaking partial text", async () => {
  mocks.ollama.mockResolvedValue({ text: "端末内の訳", provider: "ollama", device: "unknown" });
  const opts = options();
  expect(
    await translateBatch(["One", "Two"], "ja", { kind: "ollama", model: "local" }, opts),
  ).toEqual({ texts: ["端末内の訳", "端末内の訳"], provider: "ollama", device: "unknown" });
  expect(mocks.ollama.mock.calls.map(([text, , , given]) => [text, given.onText])).toEqual([
    ["One", undefined],
    ["Two", undefined],
  ]);
  expect(mocks.translate).not.toHaveBeenCalled();
});
