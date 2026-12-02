import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { browser } from "wxt/browser";

let root: Root;
vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      root = actual.createRoot(...args);
      return root;
    },
  };
});
let container: HTMLDivElement;
let translationMode: string;
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  container.id = "root";
  document.body.append(container);
  translationMode = "replace";
  vi.spyOn(browser.tabs, "query").mockImplementation(async () => [{ id: 1 }]);
  vi.spyOn(browser.storage.local, "get").mockImplementation(async () => ({ translationMode }));
  vi.spyOn(browser.storage.local, "set").mockImplementation(async (value) => {
    if ("translationMode" in value && typeof value.translationMode === "string")
      translationMode = value.translationMode;
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("restores and saves the shared display mode, waiting for storage before enabling translation", async () => {
  await act(async () => {
    await import("../entrypoints/popup/main");
  });
  const select = container.querySelector<HTMLSelectElement>("#translation-mode")!;
  const buttons = [...container.querySelectorAll<HTMLButtonElement>(".translation-actions button")];
  expect(select.value).toBe("replace");
  expect(buttons.every((button) => !button.disabled)).toBe(true);
  let finishSave!: () => void;
  vi.mocked(browser.storage.local.set).mockImplementationOnce(
    (value) =>
      new Promise<void>((resolve) => {
        finishSave = () => {
          if ("translationMode" in value && typeof value.translationMode === "string")
            translationMode = value.translationMode;
          resolve();
        };
      }),
  );
  await act(async () => {
    select.value = "below";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(browser.storage.local.set).toHaveBeenCalledWith({ translationMode: "below" });
  expect(select.disabled).toBe(true);
  expect(select.value).toBe("replace");
  expect(buttons.every((button) => button.disabled)).toBe(true);
  await act(async () => finishSave());
  expect(select.value).toBe("below");
  expect(buttons.every((button) => !button.disabled)).toBe(true);
  expect(container.querySelector('[role="status"]')?.textContent).toContain("次の翻訳から使用");
  await act(async () => root.unmount());
  vi.resetModules();
  await act(async () => {
    await import("../entrypoints/popup/main");
  });
  expect(container.querySelector<HTMLSelectElement>("#translation-mode")?.value).toBe("below");
});

it("keeps the saved mode when saving fails and reports the error", async () => {
  await act(async () => {
    await import("../entrypoints/popup/main");
  });
  vi.mocked(browser.storage.local.set).mockRejectedValueOnce(new Error("保存できません"));
  const select = container.querySelector<HTMLSelectElement>("#translation-mode")!;
  await act(async () => {
    select.value = "below";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(select.value).toBe("replace");
  expect(select.disabled).toBe(false);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("保存できません");
});

it("keeps headings original by default and saves the heading policy for the next translation", async () => {
  let translationHeadingPolicy: unknown;
  vi.mocked(browser.storage.local.get).mockImplementation(async () => ({
    translationMode,
    translationHeadingPolicy,
  }));
  vi.mocked(browser.storage.local.set).mockImplementation(async (value) => {
    if ("translationHeadingPolicy" in value)
      translationHeadingPolicy = value.translationHeadingPolicy;
  });
  await act(async () => {
    await import("../entrypoints/popup/main");
  });
  const select = container.querySelector<HTMLSelectElement>("#translation-headings")!;
  expect(container.querySelector('label[for="translation-headings"]')?.textContent).toBe(
    "ページ翻訳の見出し",
  );
  expect(Array.from(select.options, (option) => [option.value, option.textContent])).toEqual([
    ["original", "見出しは原文のまま"],
    ["translate", "見出しも翻訳"],
  ]);
  expect(select.value).toBe("original");
  await act(async () => {
    select.value = "translate";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(translationHeadingPolicy).toBe("translate");
  expect(select.value).toBe("translate");
  expect(container.querySelector('[role="status"]')?.textContent).toContain("次の翻訳から使用");
  await act(async () => root.unmount());
  vi.resetModules();
  await act(async () => {
    await import("../entrypoints/popup/main");
  });
  expect(container.querySelector<HTMLSelectElement>("#translation-headings")?.value).toBe(
    "translate",
  );
});

it("asks the background to toggle translation and reports an opened preparation page", async () => {
  vi.spyOn(browser.runtime, "sendMessage").mockImplementation((async () => ({
    ok: true,
    preparation: true,
  })) as never);
  await act(async () => {
    await import("../entrypoints/popup/main");
  });
  const button = [
    ...container.querySelectorAll<HTMLButtonElement>(".translation-actions button"),
  ].find((candidate) => candidate.textContent?.includes("日本語に翻訳"))!;
  await act(async () => button.click());
  expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
    type: "luvpame:toggle-page-translation",
    tabId: 1,
    target: "ja",
  });
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "翻訳モデルの準備ページを開きました。",
  );
});
