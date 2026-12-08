import { useEffect, useState } from "react";
import { browser } from "wxt/browser";
import { errorText, isRecord } from "../../lib/copy-protocol";
import { readTranslationSettings } from "./settings";
import {
  CHECK_TRANSLATION_READINESS,
  PREPARE_TRANSLATION,
  TOGGLE_PAGE_TRANSLATION,
  isPrepareTranslationProgress,
  isPrepareTranslationResult,
  isTranslationReadinessResult,
  type TargetLanguage,
  type TranslationDevice,
  type TranslationModel,
  type TranslationPreparationState,
  type TranslationProvider,
} from "./shared";

type ViewState =
  | { phase: "loading" }
  | { phase: "preparing"; message: string }
  | { phase: "native"; error?: string }
  | { phase: "native-preparing" }
  | { phase: "ready"; device?: TranslationDevice; message?: string }
  | { phase: "failed"; error: string }
  | { phase: "ollama"; state: Extract<TranslationPreparationState, { state: "missing" | "error" }> }
  | { phase: "resuming" };

type ChromiumTranslatorFactory = {
  availability: (options: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
  create: (options: { sourceLanguage: string; targetLanguage: string }) => Promise<unknown>;
};
const chromiumTranslator = () =>
  (globalThis as { Translator?: ChromiumTranslatorFactory }).Translator;

const modelLabels: Record<TranslationModel, string> = {
  "0.8b": "PLaMo 3 Translate 0.8B（約573MB）",
  "2b": "PLaMo 3 Translate 2B（約1.81GB）",
};
const percentIn = (message: string) => {
  const match = /(\d+)%/.exec(message);
  return match ? Math.min(100, Math.max(0, Number(match[1]))) : undefined;
};

export function TranslationPreparation() {
  const [provider, setProvider] = useState<TranslationProvider>();
  const [view, setView] = useState<ViewState>({ phase: "loading" });
  const params = new URLSearchParams(window.location.search);
  const from = Number(params.get("from"));
  const target = params.get("target");
  const sourceTab = Number.isInteger(from) && from >= 0 ? from : undefined;
  const sourceTarget: TargetLanguage = target === "ja-easy" ? "ja-easy" : "ja";
  const resumeParam = params.get("resume");
  const resumeMode = resumeParam === "page" || resumeParam === "reload" ? resumeParam : undefined;
  const canResume = sourceTab !== undefined && resumeMode !== undefined;

  const readReadiness = async (): Promise<TranslationPreparationState> => {
    const result: unknown = await browser.runtime.sendMessage({
      type: CHECK_TRANSLATION_READINESS,
    });
    if (!isTranslationReadinessResult(result))
      throw new Error("翻訳モデルの状態を確認できませんでした。");
    if (!result.ok) throw new Error(result.error);
    return result.readiness;
  };

  const prepareNativeTranslator = async () => {
    setView({ phase: "native-preparing" });
    try {
      const factory = chromiumTranslator();
      if (!factory) throw new Error("このブラウザではChromeの翻訳機能を利用できません。");
      await factory.create({ sourceLanguage: "en", targetLanguage: "ja" });
      const readiness = await readReadiness();
      if (readiness.state !== "ready")
        throw new Error("Chromeの翻訳データを有効化できませんでした。");
      setView({ phase: "ready" });
    } catch (error) {
      setView({ phase: "native", error: errorText(error) });
    }
  };

  const prepareBrowserModel = async (
    model: TranslationModel,
    message = "翻訳の準備をしています…",
  ) => {
    setView({ phase: "preparing", message });
    try {
      const result: unknown = await browser.runtime.sendMessage({
        type: PREPARE_TRANSLATION,
        model,
      });
      if (!isPrepareTranslationResult(result))
        throw new Error("モデルを準備できませんでした。再試行してください。");
      if (!result.ok) throw new Error(result.error);
      setView({ phase: "ready", device: result.device });
    } catch (error) {
      setView({ phase: "failed", error: errorText(error) });
    }
  };

  const checkOllama = async () => {
    setView({ phase: "loading" });
    try {
      const readiness = await readReadiness();
      if (readiness.state === "ready") setView({ phase: "ready" });
      else if (readiness.state === "preparing")
        setView({
          phase: "ollama",
          state: { state: "error", error: "Ollamaの状態を確認できませんでした。" },
        });
      else setView({ phase: "ollama", state: readiness });
    } catch (error) {
      setView({
        phase: "ollama",
        state: { state: "error", error: errorText(error) },
      });
    }
  };

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const nextProvider = await readTranslationSettings();
        if (!disposed) setProvider(nextProvider);
        const readiness = await readReadiness();
        if (disposed) return;
        if (nextProvider.kind === "browser") {
          if (readiness.state === "ready") setView({ phase: "ready" });
          else {
            const nativeAvailability =
              sourceTarget === "ja"
                ? await chromiumTranslator()
                    ?.availability({ sourceLanguage: "en", targetLanguage: "ja" })
                    .catch(() => undefined)
                : undefined;
            if (nativeAvailability === "downloadable" || nativeAvailability === "downloading")
              setView({ phase: "native" });
            else
              void prepareBrowserModel(
                nextProvider.model,
                readiness.state === "preparing"
                  ? (readiness.message ?? "翻訳の準備をしています…")
                  : "翻訳の準備をしています…",
              );
          }
          return;
        }
        if (readiness.state === "ready") setView({ phase: "ready" });
        else if (readiness.state === "missing" || readiness.state === "error")
          setView({ phase: "ollama", state: readiness });
        else setView({ phase: "loading" });
      } catch (error) {
        if (!disposed) setView({ phase: "failed", error: errorText(error) });
      }
    })();
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (provider?.kind !== "browser") return;
    const listener = (message: unknown, sender: { id?: string; tab?: unknown }) => {
      if (
        sender.id !== browser.runtime.id ||
        sender.tab ||
        !isPrepareTranslationProgress(message) ||
        message.model !== provider.model
      )
        return;
      setView((current) =>
        current.phase === "preparing" ? { phase: "preparing", message: message.message } : current,
      );
    };
    browser.runtime.onMessage.addListener(listener);
    return () => browser.runtime.onMessage.removeListener(listener);
  }, [provider]);

  const activateSourceTab = async () => {
    if (sourceTab === undefined) {
      window.close();
      return;
    }
    await browser.tabs.update(sourceTab, { active: true }).catch(() => {});
    window.close();
  };
  const resumeTranslation = async () => {
    if (sourceTab === undefined) return;
    setView({ phase: "resuming" });
    try {
      if (resumeMode === "reload") {
        await browser.tabs.reload(sourceTab);
        await browser.tabs.update(sourceTab, { active: true }).catch(() => {});
        window.close();
        return;
      }
      const result: unknown = await browser.runtime.sendMessage({
        type: TOGGLE_PAGE_TRANSLATION,
        tabId: sourceTab,
        target: sourceTarget,
      });
      if (!isRecord(result) || result.ok !== true)
        throw new Error(
          isRecord(result) && typeof result.error === "string"
            ? result.error
            : "翻訳を開始できませんでした。",
        );
      if (result.preparation === true) throw new Error("モデルの準備がまだ完了していません。");
      await activateSourceTab();
    } catch (error) {
      setView({ phase: "failed", error: errorText(error) });
    }
  };

  const progress = view.phase === "preparing" ? percentIn(view.message) : undefined;
  const title =
    view.phase === "ready"
      ? "翻訳モデルの準備ができました"
      : view.phase === "failed"
        ? "翻訳モデルを準備できませんでした"
        : view.phase === "ollama"
          ? "Ollamaモデルの準備が必要です"
          : view.phase === "resuming"
            ? "翻訳を開始しています"
            : "翻訳モデルを準備しています";
  return (
    <main className="prepare-page">
      <section
        className="prepare-card"
        aria-busy={
          view.phase === "preparing" ||
          view.phase === "native-preparing" ||
          view.phase === "loading"
        }
      >
        <div className="brand">
          <img src="/icon/48.png" width="48" height="48" alt="" />
          <div>
            <p className="brand-name">Luvpame</p>
            <h1>{title}</h1>
          </div>
        </div>
        {provider?.kind === "browser" ? (
          <p className="prepare-lead">
            {modelLabels[provider.model]}
            をこの端末で使えるようにしています。翻訳する文章は外部に送信しません。
          </p>
        ) : (
          <p className="prepare-lead">
            翻訳には、この端末のOllamaで使えるPLaMo Translate GGUFモデルが必要です。
          </p>
        )}
        {(view.phase === "preparing" ||
          view.phase === "native-preparing" ||
          view.phase === "loading") && (
          <>
            <div
              className={`prepare-progress${progress === undefined ? " indeterminate" : ""}`}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              aria-label="モデル準備の進行状況"
            >
              <span
                style={
                  progress === undefined ? undefined : { transform: `scaleX(${progress / 100})` }
                }
              />
            </div>
            <p role="status" className="prepare-status">
              {view.phase === "loading"
                ? "翻訳モデルの状態を確認しています…"
                : view.phase === "native-preparing"
                  ? "Chromeの翻訳データをダウンロードしています…"
                  : view.message}
            </p>
          </>
        )}
        {view.phase === "native" && (
          <>
            <p className="prepare-status">
              Chromeのオンデバイス翻訳データをダウンロードすると、大きなPLaMoモデルを準備しなくても高速に翻訳できます。
            </p>
            {view.error && (
              <p role="alert" className="prepare-status error">
                {view.error}
              </p>
            )}
          </>
        )}
        {view.phase === "ready" && (
          <p role="status" className="prepare-status success">
            {view.message ??
              (resumeMode === "reload"
                ? "元のページを再読み込みすると翻訳を再開できます。"
                : "この端末で翻訳を開始できます。")}
          </p>
        )}
        {view.phase === "failed" && (
          <p role="alert" className="prepare-status error">
            {view.error}
          </p>
        )}
        {view.phase === "ollama" && (
          <div className="prepare-ollama">
            <p role="alert" className="prepare-status error">
              {view.state.state === "missing" ? view.state.reason : view.state.error}
            </p>
            {provider?.kind === "ollama" && (
              <p className="hint">
                モデルを取得するには、端末で <code>ollama pull {provider.model}</code>{" "}
                を実行してください。
              </p>
            )}
          </div>
        )}
        <div className="prepare-actions">
          {view.phase === "native" && (
            <button
              type="button"
              className="primary-action"
              onClick={() => void prepareNativeTranslator()}
            >
              Chromeの翻訳データをダウンロード
            </button>
          )}
          {view.phase === "ready" && canResume && (
            <button
              type="button"
              className="primary-action"
              onClick={() => void resumeTranslation()}
            >
              {resumeMode === "reload" ? "再読み込みして翻訳" : "翻訳を開始"}
            </button>
          )}
          {view.phase === "failed" && provider?.kind === "browser" && (
            <button
              type="button"
              className="primary-action"
              onClick={() => void prepareBrowserModel(provider.model)}
            >
              準備を再試行
            </button>
          )}
          {view.phase === "ollama" && (
            <button type="button" className="primary-action" onClick={() => void checkOllama()}>
              状態を再確認
            </button>
          )}
          {view.phase !== "resuming" && (
            <button type="button" onClick={() => void activateSourceTab()}>
              元のページに戻る
            </button>
          )}
          <button
            type="button"
            onClick={() => void browser.runtime.openOptionsPage().catch(() => {})}
          >
            翻訳設定を開く
          </button>
        </div>
      </section>
    </main>
  );
}
