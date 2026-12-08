import { afterEach, expect, it, vi } from "vite-plus/test";
import { browser } from "wxt/browser";
import {
  readTranslationSettings,
  readTranslationModel,
  saveTranslationProvider,
  readTranslationMode,
  saveTranslationMode,
  readHeadingPolicy,
  saveHeadingPolicy,
  readSelectionTranslationActivation,
  saveSelectionTranslationActivation,
} from "./settings";
import type { HeadingPolicy } from "./shared";

afterEach(() => vi.restoreAllMocks());
it.each([{}, { translationModel: "invalid", translationBackend: "invalid" }])(
  "defaults to browser 0.8B for legacy or invalid settings (%j)",
  async (stored) => {
    vi.spyOn(browser.storage.local, "get").mockImplementation(async () => stored);
    expect(await readTranslationSettings()).toEqual({ kind: "browser", model: "0.8b" });
  },
);
it("keeps a legacy 0.8B selection and saves each backend without overwriting the other model", async () => {
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
    translationModel: "0.8b",
  }));
  expect(await readTranslationSettings()).toEqual({ kind: "browser", model: "0.8b" });
  const save = vi.spyOn(browser.storage.local, "set").mockResolvedValue();
  await saveTranslationProvider({ kind: "ollama", model: "custom-plamo:local" });
  expect(save).toHaveBeenLastCalledWith({
    translationBackend: "ollama",
    translationOllamaModel: "custom-plamo:local",
  });
  await saveTranslationProvider({ kind: "browser", model: "0.8b" });
  expect(save).toHaveBeenLastCalledWith({
    translationBackend: "browser",
    translationModel: "0.8b",
  });
});
it("reads an explicitly chosen Ollama model", async () => {
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
    translationBackend: "ollama",
    translationOllamaModel: "local-plamo:latest",
  }));
  expect(await readTranslationSettings()).toEqual({ kind: "ollama", model: "local-plamo:latest" });
});

it.each([undefined, null, "invalid", "below"])(
  "defaults invalid or missing mode %j to below",
  async (translationMode) => {
    vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({ translationMode }));
    expect(await readTranslationMode()).toBe("below");
  },
);
it("saves and reloads replacement mode", async () => {
  let stored = {};
  vi.spyOn(browser.storage.local, "set").mockImplementation(async (value) => {
    stored = value;
  });
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => stored);
  await saveTranslationMode("replace");
  expect(await readTranslationMode()).toBe("replace");
});

it.each([undefined, null, "invalid", "original"])(
  "keeps headings original for an invalid or missing heading policy %j",
  async (translationHeadingPolicy) => {
    vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
      translationHeadingPolicy,
    }));
    expect(await readHeadingPolicy()).toBe("original");
  },
);
it("saves and reloads each heading policy", async () => {
  let stored = {};
  vi.spyOn(browser.storage.local, "set").mockImplementation(async (value) => {
    stored = value;
  });
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => stored);
  await saveHeadingPolicy("translate");
  expect(await readHeadingPolicy()).toBe("translate");
  await saveHeadingPolicy("original");
  expect(await readHeadingPolicy()).toBe("original");
});
it.each([undefined, null, "invalid", "button"])(
  "defaults invalid or missing selection activation %j to button",
  async (translationSelectionActivation) => {
    vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
      translationSelectionActivation,
    }));
    expect(await readSelectionTranslationActivation()).toBe("button");
  },
);
it("saves and reloads immediate selection activation", async () => {
  let stored = {};
  vi.spyOn(browser.storage.local, "set").mockImplementation(async (value) => {
    stored = value;
  });
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => stored);
  await saveSelectionTranslationActivation("immediate");
  expect(await readSelectionTranslationActivation()).toBe("immediate");
});

it("rejects an invalid heading policy without saving it", async () => {
  const save = vi.spyOn(browser.storage.local, "set").mockResolvedValue();
  await expect(saveHeadingPolicy("invalid" as HeadingPolicy)).rejects.toThrow(Error);
  expect(save).not.toHaveBeenCalled();
});

it("preserves an explicitly saved 2B model", async () => {
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
    translationModel: "2b",
  }));
  expect(await readTranslationSettings()).toEqual({ kind: "browser", model: "2b" });
});

it("defaults a removed experimental model selection to browser 0.8B", async () => {
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
    translationModel: "2b-speculative",
  }));
  expect(await readTranslationModel()).toBe("0.8b");
  expect(await readTranslationSettings()).toEqual({ kind: "browser", model: "0.8b" });
});
