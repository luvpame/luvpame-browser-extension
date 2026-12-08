import { registerTranslationBackground } from "../../features/translate/background";
import { ensureOffscreen } from "../../lib/offscreen";
import { OFFSCREEN_PREPARE_TRANSLATION } from "../../features/translate/shared";

registerTranslationBackground();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === "bench:reset" && sender.tab) {
    (async () => {
      if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
      await chrome.storage.local.set({
        translationEnabled: true,
        translationBackend: "browser",
        translationModel: BENCH_MODEL,
      });
      await ensureOffscreen();
      const prepared = await chrome.runtime.sendMessage({
        type: OFFSCREEN_PREPARE_TRANSLATION,
        provider: { kind: "browser", model: BENCH_MODEL },
      });
      if (!prepared?.ok) throw new Error(prepared?.error ?? "モデルの準備に失敗しました。");
      respond({ ok: true });
    })().catch((error) => respond({ ok: false, error: String(error) }));
    return true;
  }
  if (message.type === "bench:telemetry" && !sender.tab) {
    chrome.tabs
      .query({ url: "http://127.0.0.1:8817/*" })
      .then(async (tabs) => {
        await Promise.all(
          tabs.map((tab) => chrome.tabs.sendMessage(tab.id, message).catch(() => {})),
        );
        respond({ ok: true });
      })
      .catch((error) => respond({ ok: false, error: String(error) }));
    return true;
  }
});
