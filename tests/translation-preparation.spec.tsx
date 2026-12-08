import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { browser } from "wxt/browser";
import { TranslationPreparation } from "../features/translate/preparation";
import {
  CHECK_TRANSLATION_READINESS,
  PREPARE_TRANSLATION,
  TOGGLE_PAGE_TRANSLATION,
} from "../features/translate/shared";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.pushState({}, "", "/prepare.html?from=7&target=ja-easy&resume=page");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({
    translationBackend: "browser",
    translationModel: "0.8b",
  }));
  const sendHandler = async (message: unknown) => {
    if (typeof message === "object" && message !== null && "type" in message) {
      if (message.type === CHECK_TRANSLATION_READINESS)
        return { ok: true, readiness: { state: "missing", reason: "not downloaded" } };
      if (message.type === PREPARE_TRANSLATION) return { ok: true, device: "cpu" };
      if (message.type === TOGGLE_PAGE_TRANSLATION) return { ok: true, active: true };
    }
    return { ok: false, error: "unexpected message" };
  };
  vi.spyOn(browser.runtime, "sendMessage").mockImplementation(sendHandler as never);
  vi.spyOn(browser.tabs, "update").mockResolvedValue({ id: 7 } as never);
  vi.spyOn(browser.tabs, "reload").mockResolvedValue(undefined as never);
  vi.spyOn(window, "close").mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.pushState({}, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("prepares the browser model automatically and resumes the original page translation", async () => {
  await act(async () => root.render(<TranslationPreparation />));
  expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
    type: PREPARE_TRANSLATION,
    model: "0.8b",
  });
  expect(container.textContent).toContain("翻訳モデルの準備ができました");
  const start = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "翻訳を開始",
  );
  expect(start).toBeDefined();
  await act(async () => start!.click());
  expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
    type: TOGGLE_PAGE_TRANSLATION,
    tabId: 7,
    target: "ja-easy",
  });
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
});

it("reloads the original page to restart automatic translation", async () => {
  window.history.pushState({}, "", "/prepare.html?from=7&target=ja&resume=reload");
  await act(async () => root.render(<TranslationPreparation />));
  const start = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "再読み込みして翻訳",
  );
  expect(start).toBeDefined();
  await act(async () => start!.click());
  expect(browser.tabs.reload).toHaveBeenCalledWith(7);
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
  expect(browser.runtime.sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: TOGGLE_PAGE_TRANSLATION }),
  );
});

it("shows the Ollama pull command when the local model is missing", async () => {
  vi.mocked(browser.storage.local.get).mockImplementation(async () => ({
    translationBackend: "ollama",
    translationOllamaModel: "plamo3-translate-ja:latest",
  }));
  vi.mocked(browser.runtime.sendMessage).mockImplementation((async () => ({
    ok: true,
    readiness: { state: "missing", reason: "Ollamaにモデルが見つかりません。" },
  })) as never);
  await act(async () => root.render(<TranslationPreparation />));
  expect(container.textContent).toContain("Ollamaモデルの準備が必要です");
  expect(container.textContent).toContain("ollama pull plamo3-translate-ja:latest");
  expect(browser.runtime.sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: PREPARE_TRANSLATION }),
  );
});

it("downloads Chrome's native translation data with a user gesture instead of preparing PLaMo", async () => {
  window.history.pushState({}, "", "/prepare.html?from=7&target=ja&resume=page");
  let downloaded = false;
  const create = vi.fn(async () => {
    downloaded = true;
    return {};
  });
  vi.stubGlobal("Translator", {
    availability: vi.fn(async () => "downloadable"),
    create,
  });
  vi.mocked(browser.runtime.sendMessage).mockImplementation((async (message: unknown) => {
    if (typeof message === "object" && message !== null && "type" in message) {
      if (message.type === CHECK_TRANSLATION_READINESS)
        return {
          ok: true,
          readiness: downloaded
            ? { state: "ready" }
            : { state: "missing", reason: "not downloaded" },
        };
      if (message.type === TOGGLE_PAGE_TRANSLATION) return { ok: true, active: true };
    }
    return { ok: false, error: "unexpected message" };
  }) as never);
  await act(async () => root.render(<TranslationPreparation />));
  expect(container.textContent).toContain("Chromeのオンデバイス翻訳データ");
  expect(browser.runtime.sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: PREPARE_TRANSLATION }),
  );
  const download = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Chromeの翻訳データをダウンロード",
  );
  expect(download).toBeDefined();
  await act(async () => download!.click());
  expect(create).toHaveBeenCalledWith({ sourceLanguage: "en", targetLanguage: "ja" });
  expect(container.textContent).toContain("翻訳モデルの準備ができました");
});
