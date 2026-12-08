import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createTranslationController, splitTranslationText } from "./content";
import {
  CANCEL_TRANSLATION,
  CANCEL_TRANSLATION_REQUEST,
  REPRIORITIZE_TRANSLATIONS,
  TRANSLATE,
  TRANSLATE_BATCH,
  isTranslationRequest,
  isTranslationBatchRequest,
} from "./shared";
import { scheduleTranslation } from "./scheduler";

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const controllers: ReturnType<typeof createTranslationController>[] = [];
const output = () =>
  Array.from(document.querySelectorAll("[data-luvpame-translation]")).map(
    (host) => host.shadowRoot?.querySelector("[data-translation-text]")?.textContent ?? "",
  );
const success = (text = "日本語の訳") => ({ ok: true, text, device: "gpu" });
const single = (text: string) => expect.objectContaining({ type: TRANSLATE, text });
const batch = (texts: string[]) => expect.objectContaining({ type: TRANSLATE_BATCH, texts });
function mount(send: (message: unknown) => Promise<unknown>) {
  const controller = createTranslationController({
    send: async (message) => {
      const result = await send(message);
      if (
        isTranslationBatchRequest(message) &&
        typeof result === "object" &&
        result !== null &&
        "ok" in result &&
        result.ok === true &&
        "text" in result &&
        !("texts" in result)
      )
        return { ...result, texts: message.texts.map(() => result.text) };
      return result;
    },
  });
  controllers.push(controller);
  controller.setEnabled(true);
  return controller;
}

afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.dispose());
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("ページ翻訳", () => {
  it("Guideの属性があっても通常の記事の範囲を優先する", async () => {
    document.body.innerHTML =
      "<main><article><p>Article paragraph.</p></article><div data-guide-section-text><div data-guide-overview><div><span>Guide explanation.</span></div></div></div></main>";
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle();
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: TRANSLATE, text: "Article paragraph." }),
    );
  });

  it("記事の見出し・段落・リストだけを翻訳し、図や操作UIのDOMを変えない", async () => {
    document.body.innerHTML = `<p>Outside article.</p><main><p>Article navigation.</p><article>
      <header><p>Author and publication date.</p></header>
      <h1><span class="sr-only">Copy link to heading</span>Article title.</h1><p>Article paragraph.</p><ul><li>Article item.</li></ul>
      <figure class="not-prose"><header>Bundle size.</header><label>Choose bundle.<input></label><div>react-dom/client.js</div></figure>
      <div>Visible explanation.<div role="img"><div>Diagram label.</div></div></div>
      <div class="not-prose"><p>Interactive demo.</p></div>
      <div role="application"><p>Application text.</p></div>
      <div role="dialog"><p>Dialog text.</p></div><div role="toolbar"><p>Toolbar text.</p></div>
      <label>Control label.</label><p translate="no">Untranslated text.</p>
      <p class="notranslate">Untranslated class.</p><pre><code>Code sample.</code></pre>
    </article></main>`;
    const original = document.body.innerHTML;
    const figure = document.querySelector("figure")!;
    const diagram = document.querySelector('[role="img"]')!;
    const figureHTML = figure.outerHTML;
    const diagramHTML = diagram.outerHTML;
    const send = vi.fn(async (_message: unknown) => success());
    const controller = mount(send);
    controller.toggle();
    await tick();
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      single("Article title."),
      batch(["Article paragraph.", "Article item.", "Visible explanation."]),
    ]);
    expect(figure.outerHTML).toBe(figureHTML);
    expect(diagram.outerHTML).toBe(diagramHTML);
    expect(output()).toHaveLength(4);
    controller.toggle();
    expect(document.body.innerHTML).toBe(original);
  });

  it("入れ子と除外を含む本文でも葉ブロックの走査結果を保つ", async () => {
    document.body.innerHTML = `<main>
      <div>Visible outer.<div hidden><p>Hidden nested.</p></div></div>
      <div>Nested parent text.<div>Nested leaf text.</div></div>
      <div><div></div>Blocked outer text.</div>
      <div><span>Inline visible.</span><div class="not-prose"><p>Excluded nested.</p></div></div>
    </main>`;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle();
    await tick();
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      single("Visible outer."),
      batch(["Nested leaf text.", "Inline visible."]),
    ]);
  });

  it("複数の記事と動的な本文追加を扱い、articleBodyが現れたら対象を切り替える", async () => {
    document.body.innerHTML =
      "<main><p>Outside the articles.</p><article><p>First article.</p></article><article><p>Second article.</p></article></main>";
    const send = vi.fn(async () => success());
    const controller = mount(send);
    controller.toggle();
    await tick();
    expect(output()).toHaveLength(2);
    const added = document.createElement("p");
    added.textContent = "Added article paragraph.";
    document.querySelector("article")!.append(added);
    await tick();
    expect(output()).toHaveLength(3);
    added.setAttribute("itemprop", "articleBody");
    await tick();
    expect(output()).toHaveLength(1);
    expect(
      added.nextElementSibling?.shadowRoot?.querySelector("[data-translation-text]")?.textContent,
    ).toBe("日本語の訳");
    added.removeAttribute("itemprop");
    await tick();
    expect(output()).toHaveLength(3);
    controller.toggle();
    expect(output()).toHaveLength(0);
  });

  it.each([
    "<p>Outside main.</p><main><p>Scoped paragraph.</p></main>",
    "<p>Outside article.</p><article><p>Scoped paragraph.</p></article>",
    '<p>Outside main.</p><div role="main"><p>Scoped paragraph.</p></div>',
    '<main><article><p>Outside articleBody.</p></article></main><div itemprop="text articleBody">Scoped paragraph.</div>',
  ])("記事のないページも意味上の本文の範囲を翻訳する（%#）", async (html) => {
    document.body.innerHTML = html;
    const send = vi.fn(async () => success());
    mount(send).toggle();
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: TRANSLATE, text: "Scoped paragraph." }),
    );
  });

  it("本文がarticleの外にあり、articleが著者紹介や関連記事だけのページも本文を翻訳する", async () => {
    document.body.innerHTML = `<main><section><p>First body paragraph.</p><p>Second body paragraph.</p><p>Third body paragraph.</p></section>
      <article><p>Author biography.</p></article><aside><article><p>Sidebar card.</p></article></aside></main>`;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle();
    await tick();
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      single("First body paragraph."),
      batch(["Second body paragraph.", "Third body paragraph.", "Author biography."]),
    ]);
  });

  it("GitHubのリポジトリトップではファイル一覧ではなくREADMEを翻訳する", async () => {
    const rows = [".agents", "docs", "skills", "README.md"]
      .map(
        (name) => `<div>
          <div class="react-directory-truncate"><a href="/repo/tree/main/${name}">${name}</a></div>
          <div class="react-directory-commit-message"><a href="/repo/commit/1">Update project files</a></div>
          <div class="react-directory-commit-age"><relative-time>Nov 8, 2026</relative-time></div>
        </div>`,
      )
      .join("");
    document.body.innerHTML = `<main>
      <div><a href="/repo/branches">91 Branches</a><a href="/repo/tags">25 Tags</a></div>
      ${rows}
      <article class="markdown-body entry-content container-lg" itemprop="text">
        <h1>open-pstack</h1>
        <p>Open Pstack brings the agent workflow to Claude Code.</p>
      </article>
    </main>`;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle();
    await tick();
    expect(send.mock.calls.map(([message]) => message)).toEqual(
      ["open-pstack", "Open Pstack brings the agent workflow to Claude Code."].map((text) =>
        expect.objectContaining({ type: TRANSLATE, text }),
      ),
    );
  });

  it("本文が非本文の領域に変わると訳を取り除き、本文に戻ると翻訳する", async () => {
    document.body.innerHTML = "<main><div><p>Article paragraph.</p></div></main>";
    const original = document.body.innerHTML;
    const region = document.querySelector("main > div")!;
    const send = vi.fn(async () => success());
    const controller = mount(send);
    controller.toggle();
    await tick();
    expect(output()).toHaveLength(1);
    region.className = "not-prose";
    await tick();
    expect(output()).toHaveLength(0);
    region.removeAttribute("class");
    await tick();
    expect(output()).toHaveLength(1);
    controller.toggle();
    expect(document.body.innerHTML).toBe(original);
  });

  it.each(["hidden", 'aria-hidden="true"', 'contenteditable="true"'])(
    "除外対象の子要素（%s）があっても可視の本文だけを翻訳し、元のDOMへ戻す",
    async (attribute) => {
      document.body.innerHTML = `<div>Hello visible world.<div ${attribute}><div>Excluded child.</div></div></div>`;
      const original = document.body.innerHTML;
      const send = vi.fn(async () => success());
      const controller = mount(send);
      controller.toggle();
      await tick();
      expect(send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: TRANSLATE, text: "Hello visible world." }),
      );
      expect(output()).toEqual(["日本語の訳"]);
      controller.toggle();
      expect(document.body.innerHTML).toBe(original);
    },
  );

  it("表とリストの構造を保ち、訳をセルや項目の内側に表示する", async () => {
    document.body.innerHTML =
      "<table><tbody><tr><td>First cell.</td><td>Second cell.</td></tr></tbody></table><ul><li>List item.</li></ul>";
    const original = document.body.innerHTML;
    const send = vi.fn(async () => success());
    const controller = mount(send);
    controller.toggle();
    await tick();
    expect(document.querySelector("tr")?.children).toHaveLength(2);
    expect(document.querySelector("ul")?.children).toHaveLength(1);
    expect(document.querySelectorAll("td > [data-luvpame-translation]")).toHaveLength(2);
    expect(document.querySelectorAll("li > [data-luvpame-translation]")).toHaveLength(1);
    expect(output()).toEqual(["日本語の訳", "日本語の訳", "日本語の訳"]);
    expect(send).toHaveBeenCalledTimes(2);
    controller.toggle();
    expect(document.body.innerHTML).toBe(original);
  });
  it("グリッド配置の本文では訳を原文と同じ列と幅に置く", async () => {
    document.body.innerHTML =
      '<main><div style="display:grid;grid-template-columns:repeat(12,1fr)"><p style="grid-column:4/span 6;justify-self:center;max-width:720px">Grid paragraph.</p></div></main>';
    const send = vi.fn(async () => success());
    mount(send).toggle();
    await tick();
    const paragraph = document.querySelector("p")!;
    const host = paragraph.nextElementSibling as HTMLElement;
    expect(host.matches("[data-luvpame-translation]")).toBe(true);
    expect(host.style.gridColumn).toBe("4/span 6");
    expect(host.style.justifySelf).toBe("center");
    expect(host.style.maxWidth).toBe("720px");
    expect(host.style.width).toBe("100%");
  });

  it("原文を保ったまま段落直後へ訳を出し、再toggleで撤去する", async () => {
    document.body.innerHTML =
      '<main><p>Hello world.</p><p>Another paragraph.</p></main><nav><p>Navigation links</p></nav><pre>const value = 1;</pre><div contenteditable="true">Editable text</div>';
    const original = document.body.innerHTML;
    const send = vi.fn(async () => success("<script>alert(1)</script> 日本語"));
    const controller = mount(send);
    expect(controller.toggle()).toEqual({ ok: true, active: true });
    await tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(document.querySelector("p")?.textContent).toBe("Hello world.");
    expect(
      document
        .querySelector("p")
        ?.nextElementSibling?.shadowRoot?.querySelector("[data-translation-text]")?.textContent,
    ).toBe("<script>alert(1)</script> 日本語");
    expect(
      document.querySelector("p")?.nextElementSibling?.shadowRoot?.querySelector("script"),
    ).toBeNull();
    controller.toggle();
    expect(document.body.innerHTML).toBe(original);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: CANCEL_TRANSLATION }));
  });

  it("停止後に到着した応答を破棄する", async () => {
    document.body.innerHTML = "<p>Hello world.</p>";
    let resolve: ((value: unknown) => void) | undefined;
    const send = vi.fn((message: unknown) => {
      if (typeof message === "object" && message && "type" in message && message.type === TRANSLATE)
        return new Promise((done) => {
          resolve = done;
        });
      return Promise.resolve(undefined);
    });
    const controller = mount(send);
    controller.toggle();
    controller.toggle();
    resolve?.(success());
    await tick();
    expect(output()).toEqual([]);
    expect(document.querySelector("p")?.textContent).toBe("Hello world.");
  });

  it("停止した翻訳の応答を待たずに再開し、遅れて届く古い訳を表示しない", async () => {
    document.body.innerHTML = "<p>Hello world.</p>";
    let resolveOld: ((value: unknown) => void) | undefined;
    const send = vi.fn((message: unknown) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      if (!resolveOld)
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      return Promise.resolve(success("再開した翻訳"));
    });
    const controller = mount(send);
    controller.toggle();
    controller.toggle();
    controller.toggle();
    await tick();
    expect(output()).toEqual(["再開した翻訳"]);
    expect(send.mock.calls.filter(([message]) => isTranslationRequest(message))).toHaveLength(2);
    resolveOld?.(success("停止した翻訳"));
    await tick();
    expect(output()).toEqual(["再開した翻訳"]);
  });

  it("停止した要求が完了しても再開中の2段落を重複送信しない", async () => {
    document.body.innerHTML = "<p>First paragraph.</p><p>Second paragraph.</p>";
    const pending: ((value: unknown) => void)[] = [];
    const send = vi.fn((message: unknown) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      return new Promise((resolve) => pending.push(resolve));
    });
    const controller = mount(send);
    controller.toggle();
    controller.toggle();
    controller.toggle();
    expect(pending).toHaveLength(4);
    pending[0]!(success("停止した翻訳"));
    pending[1]!(success("停止した2番目の翻訳"));
    await tick();
    expect(pending).toHaveLength(4);
    expect(
      [...document.querySelectorAll("[data-luvpame-translation]")].map((host) =>
        host.getAttribute("aria-busy"),
      ),
    ).toEqual(["true", "true"]);
    pending[2]!(success("最初の段落"));
    pending[3]!(success("次の段落"));
    await tick();
    expect(output()).toEqual(["最初の段落", "次の段落"]);
  });

  it.each([
    { response: success("翻訳した文章"), text: "翻訳した文章" },
    { response: { ok: false, error: "翻訳に失敗しました。" }, text: "翻訳に失敗しました。" },
  ])("待機・進捗の文言を表示せず、途中訳・応答だけを表示する（%#）", async ({ response, text }) => {
    document.body.innerHTML = "<p>Hello world.</p>";
    let resolve: ((value: unknown) => void) | undefined;
    let sessionId = "";
    let requestId = "";
    const send = vi.fn((message: unknown) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      sessionId = message.sessionId;
      requestId = message.requestId;
      return new Promise((done) => {
        resolve = done;
      });
    });
    const controller = mount(send);
    controller.toggle();
    const host = document.querySelector("[data-luvpame-translation]");
    const shadow = host?.shadowRoot;
    const indicator = shadow?.querySelector(".translation-indicator");
    expect(output()).toEqual([""]);
    expect(host?.getAttribute("aria-busy")).toBe("true");
    expect(indicator?.getAttribute("role")).toBe("status");
    expect(indicator?.getAttribute("aria-label")).toBe("翻訳中");
    expect(indicator?.textContent).toBe("");
    expect(shadow?.querySelector(".skeleton")).not.toBeNull();
    controller.progress(sessionId, requestId, {
      kind: "status",
      message: "準備中",
    });
    expect(output()).toEqual([""]);
    expect(shadow?.querySelector(".skeleton")).not.toBeNull();
    controller.progress(sessionId, requestId, { kind: "text", text: "途中の訳" });
    controller.progress(sessionId, requestId, { kind: "status", message: "表示しない" });
    expect(output()).toEqual(["途中の訳"]);
    expect(shadow?.querySelector(".skeleton")).toBeNull();
    expect(shadow?.querySelector(".translation-indicator")).toBe(indicator);
    resolve?.(response);
    await tick();
    expect(output()).toEqual([text]);
    expect(host?.getAttribute("aria-busy")).toBe("false");
    expect(shadow?.querySelector("[data-translation-text]")?.textContent).toBe(text);
  });

  it("順番待ちから全段落をbusyにし、完了した段落だけ解除する", async () => {
    document.body.innerHTML =
      "<p>First paragraph.</p><p>Second paragraph.</p><p>Third paragraph.</p><p>Fourth paragraph.</p><p>Fifth paragraph.</p>";
    const pending: ((value: unknown) => void)[] = [];
    let sessionId = "";
    let requestId = "";
    const controller = mount((message) => {
      if (!isTranslationRequest(message) && !isTranslationBatchRequest(message))
        return Promise.resolve(undefined);
      sessionId = message.sessionId;
      if (!requestId) requestId = message.requestId;
      return new Promise((resolve) => pending.push(resolve));
    });
    controller.toggle();
    const hosts = [...document.querySelectorAll("[data-luvpame-translation]")];
    expect(hosts.map((host) => host.getAttribute("aria-busy"))).toEqual([
      "true",
      "true",
      "true",
      "true",
      "true",
    ]);
    controller.progress(sessionId, requestId, { kind: "status", message: "翻訳中" });
    expect(output()).toEqual(["", "", "", "", ""]);
    pending[0]!(success("最初の訳"));
    await tick();
    expect(hosts.map((host) => host.getAttribute("aria-busy"))).toEqual([
      "false",
      "true",
      "true",
      "true",
      "true",
    ]);
    pending[1]!(success("残りの訳"));
    await tick();
    expect(hosts.map((host) => host.getAttribute("aria-busy"))).toEqual([
      "false",
      "false",
      "false",
      "false",
      "false",
    ]);
  });

  it("動的に追加、書き換えられた英文を翻訳し、消えた段落の訳も消す", async () => {
    document.body.innerHTML = "<p>First paragraph.</p>";
    const send = vi.fn(async () => success());
    const controller = mount(send);
    controller.toggle();
    await tick();
    const added = document.createElement("p");
    added.textContent = "Second paragraph.";
    document.body.append(added);
    await tick();
    expect(output()).toHaveLength(2);
    added.firstChild!.textContent = "Changed paragraph.";
    await tick();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "Changed paragraph." }));
    added.remove();
    await tick();
    expect(output()).toHaveLength(1);
    controller.setEnabled(false);
    expect(output()).toHaveLength(0);
  });

  it("書換前の翻訳が遅れて返っても新しい段落に表示しない", async () => {
    document.body.innerHTML = "<p>Old paragraph.</p>";
    let resolve: ((value: unknown) => void) | undefined;
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValue(success("新しい段落"));
    mount(send).toggle();
    document.querySelector("p")!.textContent = "New paragraph.";
    await tick();
    resolve?.(success("古い段落"));
    await tick();
    expect(output()).toEqual(["新しい段落"]);
  });
});

describe("原文を置き換えるページ翻訳", () => {
  it("リンクを平文化しつつ空白・リンク・コード・表・リストの要素を保ち、再実行で完全に戻す", async () => {
    document.body.innerHTML = `<main><article><p>  Hello <a href="/next"><em>linked world</em></a>! <code>keepCode()</code> after code.\n</p><table><tbody><tr><td>Table cell.</td></tr></tbody></table><ul><li>List item.</li></ul><nav><p>Navigation text.</p></nav><button>Button text.</button><div class="not-prose"><p>Demo text.</p></div></article></main>`;
    const original = document.body.innerHTML;
    const paragraph = document.querySelector("p")!;
    const link = document.querySelector("a")!;
    const code = document.querySelector("code")!;
    const nodes = [...paragraph.childNodes];
    const onClick = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener("click", onClick);
    const send = vi.fn(async (_message: unknown) => success("日本語"));
    const controller = mount(send);
    expect(controller.toggle("replace")).toEqual({ ok: true, active: true });
    await tick();
    expect(paragraph.textContent).toBe("  日本語 keepCode() 日本語\n");
    expect(document.querySelector("a")).toBe(link);
    expect(document.querySelector("code")).toBe(code);
    expect(document.querySelector("tr")?.children).toHaveLength(1);
    expect(document.querySelector("ul")?.children).toHaveLength(1);
    expect(document.querySelector("td")?.textContent).toBe("日本語");
    expect(document.querySelector("li")?.textContent).toBe("日本語");
    expect(document.querySelector("nav")?.textContent).toBe("Navigation text.");
    expect(document.querySelector("button")?.textContent).toBe("Button text.");
    expect(document.querySelector(".not-prose")?.textContent).toBe("Demo text.");
    expect(output()).toEqual([]);
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      single("Hello linked world!"),
      single("after code."),
      batch(["Table cell.", "List item."]),
    ]);
    expect(link.textContent).toBe("");
    expect(controller.toggle("replace")).toEqual({ ok: true, active: false });
    expect(document.body.innerHTML).toBe(original);
    nodes.forEach((node, index) => expect(paragraph.childNodes[index]).toBe(node));
    link.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("リンクをまたぐ文を1つの文字列として翻訳し、リンク表示を平文に倒してOFFで戻す", async () => {
    document.body.innerHTML = `<main><article><p>We strongly support the <a href="https://example.com/guidance">guidance issued</a> by the U.S. government urging organizations to move.</p></article></main>`;
    const original = document.body.innerHTML;
    const paragraph = document.querySelector("p")!;
    const link = document.querySelector("a")!;
    const send = vi.fn(async (_message: unknown) =>
      success("私たちは米国政府のガイダンスを強く支持します"),
    );
    const controller = mount(send);
    controller.toggle("replace");
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: TRANSLATE,
        text: "We strongly support the guidance issued by the U.S. government urging organizations to move.",
      }),
    );
    expect(paragraph.textContent).toBe("私たちは米国政府のガイダンスを強く支持します");
    expect(link.textContent).toBe("");
    expect(link.getAttribute("href")).toBe("https://example.com/guidance");
    controller.toggle("replace");
    expect(document.body.innerHTML).toBe(original);
  });

  it("空の進捗では原文を残し、途中訳の後で失敗したら原文を復元してエラーを添える", async () => {
    document.body.innerHTML = "<p>  Original sentence.\n</p>";
    const node = document.querySelector("p")!.firstChild!;
    let finish: ((value: unknown) => void) | undefined;
    let sessionId = "";
    let requestId = "";
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      sessionId = message.sessionId;
      requestId = message.requestId;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    controller.toggle("replace");
    controller.progress(sessionId, requestId, { kind: "text", text: "" });
    expect(node.textContent).toBe("  Original sentence.\n");
    controller.progress(sessionId, requestId, { kind: "text", text: "途中訳" });
    expect(node.textContent).toBe("  途中訳\n");
    finish?.({ ok: false, error: "<script>失敗</script>" });
    await tick();
    expect(node.textContent).toBe("  Original sentence.\n");
    expect(output()).toEqual(["<script>失敗</script>"]);
    expect(
      document.querySelector("[data-luvpame-translation]")?.shadowRoot?.querySelector("script"),
    ).toBeNull();
    controller.toggle("replace");
    expect(output()).toEqual([]);
  });

  it("表示方式の切替で原文を戻し、前の方式の応答や進捗を捨てる", async () => {
    document.body.innerHTML = "<p>Original sentence.</p>";
    const pending: { sessionId: string; requestId: string; finish: (value: unknown) => void }[] =
      [];
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      return new Promise((finish) => pending.push({ ...message, finish }));
    });
    controller.toggle("replace");
    const first = pending[0]!;
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "置換の途中" });
    expect(document.querySelector("p")?.textContent).toBe("置換の途中");
    controller.toggle();
    expect(document.querySelector("p")?.textContent).toBe("Original sentence.");
    expect(output()).toEqual([""]);
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "古い置換" });
    first.finish(success("古い置換"));
    pending[1]!.finish(success("下に表示する訳"));
    await tick();
    expect(document.querySelector("p")?.textContent).toBe("Original sentence.");
    expect(output()).toEqual(["下に表示する訳"]);
    controller.toggle("replace");
    expect(output()).toEqual([]);
    pending[2]!.finish(success("新しい置換"));
    await tick();
    expect(document.querySelector("p")?.textContent).toBe("新しい置換");
    controller.toggle("replace");
    expect(document.querySelector("p")?.textContent).toBe("Original sentence.");
  });

  it("同じ段落の複数Textが失敗してもエラー表示のDOM更新が収束する", async () => {
    document.body.innerHTML = "<p>First fragment. <em>Second fragment.</em></p>";
    const send = vi.fn(async () => ({ ok: false, error: "翻訳できませんでした。" }));
    const controller = mount(send);
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      mutations += records.length;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      controller.toggle("replace");
      await tick();
      const settled = mutations;
      await tick();
      expect(mutations).toBe(settled);
      expect(send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ text: "First fragment. Second fragment." }),
      );
      expect(document.querySelector("p")?.textContent).toBe("First fragment. Second fragment.");
      expect(output()).toEqual(["翻訳できませんでした。"]);
    } finally {
      observer.disconnect();
    }
  });

  it("サイトが途中訳を原文へ戻したときも古い進捗で上書きしない", async () => {
    document.body.innerHTML = "<p>Original sentence.</p>";
    const pending: { sessionId: string; requestId: string; finish: (value: unknown) => void }[] =
      [];
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      return new Promise((finish) => pending.push({ ...message, finish }));
    });
    controller.toggle("replace");
    const first = pending[0]!;
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "途中訳" });
    const node = document.querySelector("p")!.firstChild!;
    node.textContent = "Original sentence.";
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "古い続き" });
    expect(node.textContent).toBe("Original sentence.");
    first.finish(success("古い確定訳"));
    await tick();
    expect(pending).toHaveLength(2);
    pending[1]!.finish(success("新しい確定訳"));
    await tick();
    expect(node.textContent).toBe("新しい確定訳");
  });

  it("自分の英文出力を再翻訳せず、SPAの変更を原文単位で追い、サイト側の変更を復元で消さない", async () => {
    document.body.innerHTML = "<main><p>Original sentence.</p></main>";
    const send = vi.fn(async () => success("Translated English output."));
    const controller = mount(send);
    controller.toggle("replace");
    await tick();
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    const paragraph = document.querySelector("p")!;
    const node = paragraph.firstChild!;
    node.textContent = "Updated source.";
    await tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Updated source." }));
    const added = document.createElement("span");
    added.textContent = "New fragment.";
    paragraph.append(added);
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "Updated source.New fragment." }),
    );
    expect(paragraph.textContent).toBe("Translated English output.");
    node.textContent = "Site changed immediately before reset.";
    controller.toggle("replace");
    expect(node.textContent).toBe("Site changed immediately before reset.");
    expect(added.textContent).toBe("New fragment.");
  });

  it("除外への変更・本文削除で原文に戻し、非表示・停止後に届いた応答を捨てる", async () => {
    document.body.innerHTML = "<main><section><p>Original sentence.</p></section></main>";
    const pending: { sessionId: string; requestId: string; finish: (value: unknown) => void }[] =
      [];
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      return new Promise((finish) => pending.push({ ...message, finish }));
    });
    const region = document.querySelector("section")!;
    const paragraph = document.querySelector("p")!;
    controller.toggle("replace");
    const first = pending[0]!;
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "途中訳" });
    region.setAttribute("translate", "no");
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "除外後" });
    expect(paragraph.textContent).toBe("途中訳");
    await tick();
    expect(paragraph.textContent).toBe("Original sentence.");
    first.finish(success("除外後の古い訳"));
    region.removeAttribute("translate");
    await tick();
    const second = pending[1]!;
    controller.progress(second.sessionId, second.requestId, { kind: "text", text: "新しい途中訳" });
    paragraph.remove();
    await tick();
    expect(paragraph.textContent).toBe("Original sentence.");
    second.finish(success("削除した段落の訳"));
    document.querySelector("main")!.append(paragraph);
    await tick();
    const third = pending[2]!;
    controller.progress(third.sessionId, third.requestId, { kind: "text", text: "停止前の途中訳" });
    controller.setEnabled(false);
    expect(paragraph.textContent).toBe("Original sentence.");
    third.finish(success("停止後の訳"));
    await tick();
    expect(paragraph.textContent).toBe("Original sentence.");
  });

  it("サイトが原文を書き換えた直後の古い進捗を破棄し、新しい原文を復元する", async () => {
    document.body.innerHTML = "<p>Old sentence.</p>";
    const pending: { sessionId: string; requestId: string; finish: (value: unknown) => void }[] =
      [];
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      return new Promise((finish) => pending.push({ ...message, finish }));
    });
    controller.toggle("replace");
    const first = pending[0]!;
    const node = document.querySelector("p")!.firstChild!;
    node.textContent = "New sentence.";
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "古い途中訳" });
    expect(node.textContent).toBe("New sentence.");
    first.finish(success("古い訳"));
    await tick();
    pending[1]!.finish(success("新しい訳"));
    await tick();
    expect(node.textContent).toBe("新しい訳");
    controller.dispose();
    expect(node.textContent).toBe("New sentence.");
  });
});

describe("選択翻訳", () => {
  function select(html = "<p>A selected English sentence.</p>") {
    document.body.innerHTML = html;
    const node = document.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(node);
    Object.defineProperty(range, "getBoundingClientRect", {
      value: () => ({ left: 20, bottom: 40 }),
    });
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  }

  it("ドラッグ完了位置に表示し、その後のマウス移動には追従しない", () => {
    mount(async () => success());
    document.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    select();
    expect(document.querySelector('[data-luvpame-translation="selection"]')).toBeNull();
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, clientX: 360, clientY: 220 }));
    const host = document.querySelector<HTMLElement>('[data-luvpame-translation="selection"]')!;
    expect(host.style.left).toBe("370px");
    expect(host.style.top).toBe("232px");
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 600, clientY: 400 }));
    document.dispatchEvent(new Event("selectionchange"));
    expect(host.style.left).toBe("370px");
    expect(host.style.top).toBe("232px");
  });

  it("同じ文章を選択し直した場合も新しい完了位置に表示する", () => {
    mount(async () => success());
    select();
    document.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, clientX: 460, clientY: 240 }));
    const host = document.querySelector<HTMLElement>('[data-luvpame-translation="selection"]')!;
    expect(host.style.left).toBe("470px");
    expect(host.style.top).toBe("252px");
  });

  it("キーボードで選択した場合は選択範囲の近くに表示する", () => {
    mount(async () => success());
    select();
    const host = document.querySelector<HTMLElement>('[data-luvpame-translation="selection"]')!;
    expect(host.style.left).toBe("30px");
    expect(host.style.top).toBe("52px");
  });

  it("既定では選択だけでは送らず、ボタンを押して翻訳を開始する", async () => {
    const send = vi.fn(async () => success("選択した文章"));
    mount(send);
    select();
    await tick();
    expect(send).not.toHaveBeenCalled();
    document
      .querySelector('[data-luvpame-translation="selection"]')
      ?.shadowRoot?.querySelector<HTMLElement>(".trigger")
      ?.click();
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: TRANSLATE,
        priority: "selection",
        text: "A selected English sentence.",
      }),
    );
  });

  it("選択だけで翻訳を開始する設定ではパネルと要求を直に出す", async () => {
    const send = vi.fn(async () => success("選択した文章"));
    const controller = mount(send);
    controller.setSelectionActivation("immediate");
    select();
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: TRANSLATE,
        priority: "selection",
        text: "A selected English sentence.",
      }),
    );
    const shadow = document.querySelector('[data-luvpame-translation="selection"]')?.shadowRoot;
    expect(shadow?.querySelector(".trigger")).toBeNull();
    expect(shadow?.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("画面右下ではボタンと翻訳パネルを画面内に収める", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const panel = this.shadowRoot?.querySelector('[role="dialog"]');
        return new DOMRect(0, 0, panel ? 400 : 40, panel ? 260 : 40);
      },
    );
    mount(async () => success());
    document.dispatchEvent(new MouseEvent("mousedown", { button: 0 }));
    select();
    document.dispatchEvent(
      new MouseEvent("mouseup", {
        button: 0,
        clientX: window.innerWidth - 2,
        clientY: window.innerHeight - 2,
      }),
    );
    const host = document.querySelector<HTMLElement>('[data-luvpame-translation="selection"]')!;
    expect(Number.parseFloat(host.style.left) + 40).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(Number.parseFloat(host.style.top) + 40).toBeLessThanOrEqual(window.innerHeight - 8);
    host.shadowRoot?.querySelector("button")?.click();
    await tick();
    expect(Number.parseFloat(host.style.left) + 400).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(Number.parseFloat(host.style.top) + 260).toBeLessThanOrEqual(window.innerHeight - 8);
  });

  it("やさしいページ翻訳中も選択翻訳先は通常の日本語を使う", async () => {
    document.body.innerHTML = "<p>A selected English sentence.</p>";
    const requests: unknown[] = [];
    const controller = mount(async (message) => {
      requests.push(message);
      return success();
    });
    controller.toggle("below", "ja-easy");
    await tick();
    select();
    document
      .querySelector('[data-luvpame-translation="selection"]')
      ?.shadowRoot?.querySelector("button")
      ?.click();
    await tick();
    expect(requests).toContainEqual(
      expect.objectContaining({ type: TRANSLATE, priority: "page", target: "ja-easy" }),
    );
    expect(requests).toContainEqual(
      expect.objectContaining({ type: TRANSLATE, priority: "selection", target: "ja" }),
    );
  });

  it.each([
    { response: success("選択した文章"), text: "選択した文章" },
    { response: { ok: false, error: "翻訳に失敗しました。" }, text: "翻訳に失敗しました。" },
  ])("選択翻訳の進捗中はbusyを保ち、応答時に終了する（%#）", async ({ response, text }) => {
    let finish: ((value: unknown) => void) | undefined;
    let sessionId = "";
    let requestId = "";
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      sessionId = message.sessionId;
      requestId = message.requestId;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    select();
    const shadow = document.querySelector('[data-luvpame-translation="selection"]')?.shadowRoot;
    shadow?.querySelector("button")?.click();
    const panel = shadow?.querySelector('[role="dialog"]');
    const indicator = panel?.querySelector(".translation-indicator");
    expect(panel?.getAttribute("aria-busy")).toBe("true");
    expect(panel?.querySelector('[role="status"]')?.textContent).toBe("");
    expect(panel?.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("翻訳中");
    expect(panel?.querySelector(".skeleton")).not.toBeNull();
    controller.progress(sessionId, requestId, {
      kind: "status",
      message: "準備中",
    });
    expect(panel?.querySelector('[role="status"]')?.textContent).toBe("");
    expect(panel?.querySelector(".skeleton")).not.toBeNull();
    controller.progress(sessionId, requestId, { kind: "text", text: "選択の途中訳" });
    controller.progress(sessionId, requestId, { kind: "status", message: "上書きしない" });
    controller.progress(sessionId, "old-request", { kind: "text", text: "古い要求" });
    expect(panel?.querySelector('[role="status"]')?.textContent).toBe("選択の途中訳");
    expect(panel?.querySelector(".skeleton")).toBeNull();
    expect(panel?.querySelector(".translation-indicator")).toBe(indicator);
    finish?.(response);
    await tick();
    expect(panel?.getAttribute("aria-busy")).toBe("false");
    expect(panel?.querySelector('[role="status"]')?.textContent).toBe(text);
  });

  it("閉じた選択翻訳の応答が新しい選択のbusyを解除しない", async () => {
    const pending: ((value: unknown) => void)[] = [];
    mount((message) =>
      isTranslationRequest(message)
        ? new Promise((resolve) => pending.push(resolve))
        : Promise.resolve(undefined),
    );
    select();
    const first = document.querySelector('[data-luvpame-translation="selection"]');
    first?.shadowRoot?.querySelector("button")?.click();
    first?.shadowRoot?.querySelector("button")?.click();
    expect(first?.isConnected).toBe(false);
    select("<p>Another selected English sentence.</p>");
    const second = document.querySelector('[data-luvpame-translation="selection"]');
    second?.shadowRoot?.querySelector("button")?.click();
    pending[0]!(success("古い選択"));
    await tick();
    expect(second?.shadowRoot?.querySelector('[role="dialog"]')?.getAttribute("aria-busy")).toBe(
      "true",
    );
    pending[1]!(success("新しい選択"));
    await tick();
    expect(second?.shadowRoot?.querySelector('[role="dialog"]')?.getAttribute("aria-busy")).toBe(
      "false",
    );
  });

  it("翻訳UIへのフォーカスで選択が消えても翻訳を継続し、ページ側の解除で閉じる", async () => {
    let finish: ((value: unknown) => void) | undefined;
    const send = vi.fn((message: unknown) =>
      isTranslationRequest(message)
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(undefined),
    );
    mount(send);
    select();
    const host = document.querySelector('[data-luvpame-translation="selection"]');
    host?.shadowRoot?.querySelector("button")?.click();
    expect(document.activeElement).toBe(host);
    document.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(host?.isConnected).toBe(true);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: CANCEL_TRANSLATION }));
    finish?.(success("選択した文章"));
    await tick();
    expect(host?.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe("選択した文章");
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    document.dispatchEvent(new Event("selectionchange"));
    expect(host?.isConnected).toBe(false);
  });

  it("翻訳UIにフォーカスがあっても新しいページ選択へ切り替える", () => {
    mount(async () => success());
    select();
    const host = document.querySelector('[data-luvpame-translation="selection"]');
    host?.shadowRoot?.querySelector("button")?.click();
    expect(document.activeElement).toBe(host);
    select("<p>Another selected English sentence.</p>");
    expect(host?.isConnected).toBe(false);
    expect(
      document
        .querySelector('[data-luvpame-translation="selection"]')
        ?.shadowRoot?.querySelector("button")
        ?.getAttribute("aria-label"),
    ).toBe("選択した文章を日本語に翻訳");
  });

  it("選択位置のアイコンから安全なpopup訳を表示しEscapeで閉じる", async () => {
    const send = vi.fn(async () => success("選択した文章"));
    mount(send);
    select();
    const host = document.querySelector('[data-luvpame-translation="selection"]');
    const button = host?.shadowRoot?.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBe("選択した文章を日本語に翻訳");
    expect(button?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    button?.click();
    await tick();
    expect(host?.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe("選択した文章");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector('[data-luvpame-translation="selection"]')).toBeNull();
  });

  it("自動翻訳から除外した図でも、明示的に選択した文章は翻訳する", async () => {
    const send = vi.fn(async () => success("選択した図の文章"));
    mount(send);
    select('<figure class="not-prose"><p>A selected diagram label.</p></figure>');
    const host = document.querySelector('[data-luvpame-translation="selection"]');
    host?.shadowRoot?.querySelector("button")?.click();
    await tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: TRANSLATE, text: "A selected diagram label." }),
    );
    expect(host?.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe(
      "選択した図の文章",
    );
  });

  it("ページや本文内のスクロールで翻訳モーダルと処理中の要求を閉じない", async () => {
    const pending = Promise.withResolvers<unknown>();
    const send = vi.fn((message: unknown) =>
      isTranslationRequest(message) ? pending.promise : Promise.resolve(undefined),
    );
    mount(send);
    select();
    const host = document.querySelector('[data-luvpame-translation="selection"]')!;
    host.shadowRoot?.querySelector("button")?.click();
    window.dispatchEvent(new Event("scroll"));
    host.shadowRoot?.querySelector(".text")?.dispatchEvent(new Event("scroll", { composed: true }));
    expect(host.isConnected).toBe(true);
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: CANCEL_TRANSLATION }));
    pending.resolve(success("スクロール後も届く訳文"));
    await tick();
    expect(host.shadowRoot?.querySelector('[role="status"]')?.textContent).toBe(
      "スクロール後も届く訳文",
    );
    window.dispatchEvent(new Event("scroll"));
    expect(host.isConnected).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(host.isConnected).toBe(false);
  });

  it("選択変更、スクロール、機能OFFでUIと保留中の翻訳を閉じる", () => {
    const send = vi.fn(async () => success());
    const controller = mount(send);
    select();
    document.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    expect(output()).toHaveLength(0);
    select();
    window.dispatchEvent(new Event("scroll"));
    expect(output()).toHaveLength(0);
    select();
    controller.setEnabled(false);
    expect(output()).toHaveLength(0);
  });
});

it("長文を欠落なしで1200文字以下へ分割する", () => {
  const text = "An English sentence with some words. ".repeat(200);
  const chunks = splitTranslationText(text);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.every((chunk) => chunk.length <= 1200)).toBe(true);
  expect(chunks.join(" ")).toBe(text.trim());
  expect(splitTranslationText("a".repeat(2500)).join("")).toBe("a".repeat(2500));
});

it.each([
  "x".repeat(1199) + "😀tail",
  "x".repeat(1199) + "😀" + "x".repeat(1197) + "😀tail",
  "あ".repeat(2500),
])("サロゲートペアを壊さず1200文字以下へ分割する（%#）", (text) => {
  const chunks = splitTranslationText(text);
  expect(chunks.join("")).toBe(text);
  expect(chunks.every((chunk) => chunk.length <= 1200 && chunk.isWellFormed())).toBe(true);
});

it("rechecks the viewport before filling each free paragraph slot", async () => {
  const labels = [
    "First offscreen.",
    "Second near.",
    "Third visible.",
    "Fourth near.",
    "Fifth offscreen.",
    "Sixth moves.",
  ];
  const texts = labels.map((label) => `${label} ${"Padding text. ".repeat(47)}`.trim());
  document.body.innerHTML = texts.map((text) => `<p>${text}</p>`).join("");
  const elements = [...document.querySelectorAll("p")];
  const tops = [-2000, 900, 20, 1000, 3000, 4000];
  elements.forEach((element, index) =>
    vi
      .spyOn(element, "getBoundingClientRect")
      .mockImplementation(() => new DOMRect(0, tops[index], 400, 20)),
  );
  const pending: (() => void)[] = [];
  const sent: string[] = [];
  const controller = mount((message) => {
    if (!isTranslationRequest(message)) return Promise.resolve(undefined);
    sent.push(message.text);
    return new Promise((resolve) => pending.push(() => resolve(success(message.text))));
  });
  controller.toggle();
  expect(sent).toEqual([texts[2], texts[1], texts[3], texts[0]]);
  tops[5] = 30;
  pending[0]?.();
  await tick();
  expect(sent.at(-1)).toBe(texts[5]);
  pending[1]?.();
  await tick();
  expect(sent.at(-1)).toBe(texts[4]);
  pending[2]?.();
  pending[3]?.();
  pending[4]?.();
  pending[5]?.();
  await tick();
});

it("keeps two warm GPU chunks in flight despite delayed messaging", async () => {
  vi.useFakeTimers();
  try {
    document.body.innerHTML = Array.from(
      { length: 12 },
      (_, index) => `<p>Paragraph ${index}.</p>`,
    ).join("");
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let warm = false;
    let active = 0;
    let peak = 0;
    const resource = {
      group: "gpu",
      capacity: () => (warm ? 2 : 1),
    };
    const controller = mount(async (message) => {
      if (!isTranslationRequest(message) && !isTranslationBatchRequest(message)) return undefined;
      await delay(5);
      const result = await scheduleTranslation(
        { signal: new AbortController().signal, onProgress: vi.fn() },
        async () => {
          warm = true;
          active += 1;
          peak = Math.max(peak, active);
          await delay(30);
          active -= 1;
          return isTranslationBatchRequest(message)
            ? { ok: true, texts: message.texts, device: "gpu" }
            : success(message.text);
        },
        resource,
      );
      await delay(10);
      return result;
    });
    controller.toggle();
    await vi.runAllTimersAsync();
    expect(peak).toBe(2);
    expect(active).toBe(0);
    expect(output()).toEqual(Array.from({ length: 12 }, (_, index) => `Paragraph ${index}.`));
  } finally {
    vi.useRealTimers();
  }
});

it("keeps completed chunks while streaming the current one and ignores old requests and changed source", async () => {
  document.body.innerHTML = `<p>${"Hello world. ".repeat(150)}</p>`;
  const requests: { sessionId: string; requestId: string; finish: (value: unknown) => void }[] = [];
  const controller = mount((message) => {
    if (!isTranslationRequest(message)) return Promise.resolve(undefined);
    return new Promise((finish) =>
      requests.push({ sessionId: message.sessionId, requestId: message.requestId, finish }),
    );
  });
  controller.toggle();
  const first = requests[0]!;
  controller.progress(first.sessionId, first.requestId, { kind: "text", text: "途中" });
  controller.progress(first.sessionId, first.requestId, {
    kind: "status",
    message: "上書きしない",
  });
  expect(output()).toEqual(["途中"]);
  first.finish(success("確定した前半"));
  await tick();
  const second = requests[1]!;
  controller.progress(second.sessionId, second.requestId, { kind: "text", text: "後半の途中" });
  await tick();
  expect(output()).toEqual(["確定した前半\n後半の途中"]);
  controller.progress(first.sessionId, first.requestId, { kind: "text", text: "古い前半" });
  expect(output()).toEqual(["確定した前半\n後半の途中"]);
  document.querySelector("p")!.textContent = "Replaced source.";
  controller.progress(second.sessionId, second.requestId, { kind: "text", text: "変更前の訳" });
  expect(output()).toEqual(["確定した前半\n後半の途中"]);
  second.finish(success("変更前の確定訳"));
  await tick();
  requests[2]?.finish(success("置換後"));
  await tick();
  expect(output()).toEqual(["置換後"]);
});

describe.each(["below", "replace"] as const)("長文の並列翻訳 %s", (mode) => {
  const source = "Hello world. ".repeat(350).trim();
  const pending: {
    sessionId: string;
    requestId: string;
    finish: (value: unknown) => void;
  }[] = [];
  const start = () => {
    pending.length = 0;
    document.body.innerHTML = `<p>${source}</p>`;
    const controller = mount((message) => {
      if (!isTranslationRequest(message)) return Promise.resolve(undefined);
      return new Promise((finish) => pending.push({ ...message, finish }));
    });
    controller.toggle(mode);
    return controller;
  };
  const displayed = () =>
    mode === "below" ? output()[0] : document.querySelector("p")?.textContent;

  it("2片ずつ送り、後続が先に完了しても先頭から連続する訳だけを表示する", async () => {
    const controller = start();
    expect(pending).toHaveLength(2);
    const first = pending[0]!;
    const second = pending[1]!;
    controller.progress(second.sessionId, second.requestId, { kind: "text", text: "後半の途中" });
    expect(displayed()).toBe(mode === "below" ? "" : source);
    second.finish(success("2番目"));
    await tick();
    expect(pending).toHaveLength(3);
    expect(displayed()).toBe(mode === "below" ? "" : source);
    const third = pending[2]!;
    controller.progress(third.sessionId, third.requestId, { kind: "text", text: "3番目の途中" });
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "最初の途中" });
    expect(displayed()).toBe("最初の途中");
    first.finish(success("最初"));
    await tick();
    expect(pending).toHaveLength(4);
    expect(displayed()).toBe("最初\n2番目\n3番目の途中");
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "古い進捗" });
    expect(displayed()).toBe("最初\n2番目\n3番目の途中");
    third.finish(success("3番目"));
    pending[3]!.finish(success("最後"));
    await tick();
    expect(displayed()).toBe("最初\n2番目\n3番目\n最後");
    expect(pending).toHaveLength(4);
  });

  it("停止後の両片の進捗と完了を無視し、次の片を送信しない", async () => {
    const controller = start();
    expect(pending).toHaveLength(2);
    controller.toggle(mode);
    for (const request of pending) {
      controller.progress(request.sessionId, request.requestId, {
        kind: "text",
        text: "古い途中訳",
      });
      request.finish(success("古い訳"));
    }
    await tick();
    expect(pending).toHaveLength(2);
    expect(output()).toEqual([]);
    expect(document.querySelector("p")?.textContent).toBe(source);
  });

  it("片方の失敗後に残った進捗や完了がエラーと原文を上書きしない", async () => {
    const controller = start();
    const first = pending[0]!;
    const second = pending[1]!;
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "途中訳" });
    second.finish({ ok: false, error: "翻訳エラー" });
    await tick();
    expect(output()).toEqual(["翻訳エラー"]);
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "エラー後の進捗" });
    first.finish(success("エラー後の完了"));
    await tick();
    expect(output()).toEqual(["翻訳エラー"]);
    expect(document.querySelector("p")?.textContent).toBe(source);
    expect(pending).toHaveLength(2);
  });
});

describe.each(["below", "replace"] as const)("表示方式 %s と翻訳先", (mode) => {
  it("data-asで段落を表す本文を個別に翻訳し、強調要素を保って解除する", async () => {
    document.body.innerHTML = `<main><div>
      <span data-as="p"><strong>Autoapprover</strong> evaluates selected pull requests.</span>
      <span data-as="p">Configure approval settings.</span>
      <h2>注意事項</h2><ul><li>Review important changes.</li></ul>
    </div></main>`;
    const original = document.body.innerHTML;
    const paragraphs = Array.from(document.querySelectorAll('[data-as="p"]'));
    const strong = document.querySelector("strong");
    const send = vi.fn(async (_message: unknown) => success());
    const controller = mount(send);
    controller.toggle(mode);
    await tick();
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      single("Autoapprover evaluates selected pull requests."),
      batch(["Configure approval settings.", "Review important changes."]),
    ]);
    expect(document.querySelector("strong")).toBe(strong);
    expect(paragraphs.map((paragraph) => paragraph.textContent)).toEqual(
      mode === "below"
        ? ["Autoapprover evaluates selected pull requests.", "Configure approval settings."]
        : ["日本語の訳", "日本語の訳"],
    );
    expect(output()).toEqual(mode === "below" ? ["日本語の訳", "日本語の訳", "日本語の訳"] : []);
    controller.toggle(mode);
    expect(document.body.innerHTML).toBe(original);
    expect(document.querySelector("strong")).toBe(strong);
  });

  it.each(["ja", "ja-easy"] as const)(
    "%s を指定方式で表示し同じ組合せで解除する",
    async (target) => {
      document.body.innerHTML = "<p>Original sentence.</p>";
      const send = vi.fn(async (_message: unknown) => success());
      const controller = mount(send);
      controller.toggle(mode, target);
      await tick();
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: TRANSLATE, target }));
      expect(document.querySelector("p")?.textContent).toBe(
        mode === "replace" ? "日本語の訳" : "Original sentence.",
      );
      expect(output()).toEqual(mode === "below" ? ["日本語の訳"] : []);
      expect(controller.toggle(mode, target)).toEqual({ ok: true, active: false });
      expect(document.body.innerHTML).toBe("<p>Original sentence.</p>");
    },
  );
  it("翻訳先を切り替えると原文を再翻訳し、古い進捗と応答を無視する", async () => {
    document.body.innerHTML = "<p>Original sentence.</p>";
    const pending: { sessionId: string; requestId: string; finish: (result: unknown) => void }[] =
      [];
    const controller = mount(async (message) => {
      if (!isTranslationRequest(message)) return { ok: true };
      expect(message.text).toBe("Original sentence.");
      return new Promise((finish) => pending.push({ ...message, finish }));
    });
    controller.toggle(mode, "ja");
    const first = pending[0]!;
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "通常の途中訳" });
    expect(controller.toggle(mode, "ja-easy")).toEqual({ ok: true, active: true });
    controller.progress(first.sessionId, first.requestId, { kind: "text", text: "古い途中訳" });
    first.finish(success("古い完了訳"));
    await tick();
    expect(document.querySelector("p")?.textContent).toBe("Original sentence.");
    expect(output().join("")).not.toContain("古い");
    pending[1]!.finish(success("やさしい訳"));
    await tick();
    expect(mode === "below" ? output()[0] : document.querySelector("p")?.textContent).toBe(
      "やさしい訳",
    );
  });
});

describe.each(["below", "replace"] as const)("見出しの翻訳設定 %s", (mode) => {
  const requested = (send: { mock: { calls: unknown[][] } }) =>
    send.mock.calls
      .map(([message]) => message)
      .filter(isTranslationRequest)
      .map((message) => message.text);
  const page = `<main><article>
      <h1>Article title</h1><div><h2>Why this CLI</h2></div>
      <h3>Third heading</h3><h4>Fourth heading</h4><h5>Fifth heading</h5><h6>Sixth heading</h6>
      <div role="heading" aria-level="2">Role heading</div>
      <div role="heading" aria-level="3"><div>Nested role heading</div></div>
      <p>Ordinary paragraph.</p>
    </article></main>`;
  const headingTexts = [
    "Article title",
    "Why this CLI",
    "Third heading",
    "Fourth heading",
    "Fifth heading",
    "Sixth heading",
    "Role heading",
    "Nested role heading",
  ];

  it("originalではh1〜h6とrole=headingを原文のまま残し、本文だけを翻訳する", async () => {
    document.body.innerHTML = page;
    const original = document.body.innerHTML;
    const send = vi.fn(async (_message: unknown) => success());
    const controller = mount(send);
    controller.toggle(mode, "ja", "original");
    await tick();
    expect(requested(send)).toEqual(["Ordinary paragraph."]);
    expect(output()).toEqual(mode === "below" ? ["日本語の訳"] : []);
    expect(document.querySelector("p")?.textContent).toBe(
      mode === "replace" ? "日本語の訳" : "Ordinary paragraph.",
    );
    expect(controller.toggle(mode, "ja", "original")).toEqual({ ok: true, active: false });
    expect(document.body.innerHTML).toBe(original);
  });

  it("translateでは見出しも本文と同じように翻訳する", async () => {
    document.body.innerHTML = page;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle(mode, "ja", "translate");
    await tick();
    expect(requested(send)).toEqual([...headingTexts, "Ordinary paragraph."]);
    expect(output()).toHaveLength(mode === "below" ? headingTexts.length + 1 : 0);
    expect(
      Array.from(
        document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]'),
        (heading) => heading.textContent,
      ),
    ).toEqual(mode === "replace" ? headingTexts.map(() => "日本語の訳") : headingTexts);
  });

  it("有効中に見出しの設定を変えると停止せず翻訳し直し、同じ設定で解除する", async () => {
    document.body.innerHTML = "<main><h2>Why this CLI</h2><p>Ordinary paragraph.</p></main>";
    const original = document.body.innerHTML;
    const heading = document.querySelector("h2")!;
    const send = vi.fn(async (_message: unknown) => success());
    const controller = mount(send);
    controller.toggle(mode, "ja", "original");
    await tick();
    send.mockClear();
    expect(controller.toggle(mode, "ja", "translate")).toEqual({ ok: true, active: true });
    await tick();
    expect(requested(send)).toEqual(["Why this CLI", "Ordinary paragraph."]);
    expect(output()).toHaveLength(mode === "below" ? 2 : 0);
    expect(heading.textContent).toBe(mode === "replace" ? "日本語の訳" : "Why this CLI");
    send.mockClear();
    expect(controller.toggle(mode, "ja", "original")).toEqual({ ok: true, active: true });
    await tick();
    expect(requested(send)).toEqual(["Ordinary paragraph."]);
    expect(output()).toHaveLength(mode === "below" ? 1 : 0);
    expect(heading.textContent).toBe("Why this CLI");
    expect(controller.toggle(mode, "ja", "original")).toEqual({ ok: true, active: false });
    expect(document.body.innerHTML).toBe(original);
  });

  it("originalでは後からrole=headingになった要素の訳を外し、外れると翻訳し直す", async () => {
    document.body.innerHTML = "<main><div>Why this CLI</div><p>Ordinary paragraph.</p></main>";
    const region = document.querySelector("main > div")!;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle(mode, "ja", "original");
    await tick();
    expect(requested(send)).toEqual(["Why this CLI", "Ordinary paragraph."]);
    region.setAttribute("role", "heading");
    await tick();
    expect(region.textContent).toBe("Why this CLI");
    expect(output()).toHaveLength(mode === "below" ? 1 : 0);
    send.mockClear();
    region.removeAttribute("role");
    await tick();
    expect(requested(send)).toEqual(["Why this CLI"]);
    expect(output()).toHaveLength(mode === "below" ? 2 : 0);
    expect(region.textContent).toBe(mode === "replace" ? "日本語の訳" : "Why this CLI");
  });

  const mixed =
    '<main><div><span role="heading" aria-level="2">Why this CLI</span> Loose text.</div></main>';

  it("originalでは段落の中のrole=headingを原文のまま残し、残りの本文を翻訳する", async () => {
    document.body.innerHTML = mixed;
    const original = document.body.innerHTML;
    const send = vi.fn(async (_message: unknown) => success());
    const controller = mount(send);
    controller.toggle(mode, "ja", "original");
    await tick();
    expect(requested(send)).toEqual(["Loose text."]);
    expect(output()).toEqual(mode === "below" ? ["日本語の訳"] : []);
    expect(document.querySelector('[role="heading"]')?.textContent).toBe("Why this CLI");
    expect(document.querySelector("main > div")?.textContent).toBe(
      mode === "replace" ? "Why this CLI 日本語の訳" : "Why this CLI Loose text.",
    );
    controller.toggle(mode, "ja", "original");
    expect(document.body.innerHTML).toBe(original);
  });

  it("translateでは段落の中のrole=headingも残りの本文と一緒に翻訳する", async () => {
    document.body.innerHTML = mixed;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle(mode, "ja", "translate");
    await tick();
    expect(requested(send)).toEqual(["Why this CLI Loose text."]);
    expect(output()).toEqual(mode === "below" ? ["日本語の訳"] : []);
    expect(document.querySelector("main > div")?.textContent).toBe(
      mode === "replace" ? "日本語の訳" : "Why this CLI Loose text.",
    );
  });

  it("originalでは段落の中で後からrole=headingになった部分を原文に戻し、外れると翻訳し直す", async () => {
    document.body.innerHTML = "<main><div><span>Why this CLI</span> Loose text.</div></main>";
    const span = document.querySelector("span")!;
    const send = vi.fn(async (_message: unknown) => success());
    mount(send).toggle(mode, "ja", "original");
    await tick();
    send.mockClear();
    span.setAttribute("role", "heading");
    await tick();
    expect(requested(send)).toEqual(["Loose text."]);
    expect(output()).toEqual(mode === "below" ? ["日本語の訳"] : []);
    expect(document.querySelector("main > div")?.textContent).toBe(
      mode === "replace" ? "Why this CLI 日本語の訳" : "Why this CLI Loose text.",
    );
    send.mockClear();
    span.removeAttribute("role");
    await tick();
    expect(requested(send)).toEqual(["Why this CLI Loose text."]);
    expect(output()).toEqual(mode === "below" ? ["日本語の訳"] : []);
    expect(span.textContent).toBe(mode === "replace" ? "" : "Why this CLI");
    if (mode === "replace")
      expect(document.querySelector("main > div")?.textContent).toBe("日本語の訳");
  });

  it.each(["original", "translate"] as const)(
    "%sでも見出しを含むdivの地の文は新たに翻訳しない",
    async (headings) => {
      document.body.innerHTML =
        "<main><div><h2>Why this CLI</h2>Loose text.</div><p>Ordinary paragraph.</p></main>";
      const send = vi.fn(async (_message: unknown) => success());
      mount(send).toggle(mode, "ja", headings);
      await tick();
      expect(requested(send)).toEqual(
        headings === "original" ? ["Ordinary paragraph."] : ["Why this CLI", "Ordinary paragraph."],
      );
      expect(document.querySelector("main > div")?.lastChild?.textContent).toBe("Loose text.");
    },
  );
});

it("keeps the first paragraph and headings separate while batching plain short labels", async () => {
  document.body.innerHTML =
    '<article><h1>Article heading</h1><div role="heading">Role heading</div><div role="heading"><div>Nested heading</div></div><p>Version 3</p><p>Saved settings</p><p>Next action</p></article>';
  const send = vi.fn(async (message: unknown) => {
    if (isTranslationBatchRequest(message))
      return { ok: true, texts: ["バージョン3", "設定済み", "次へ"], device: "gpu" };
    return success("見出し");
  });
  const controller = mount(send);
  controller.toggle("below", "ja", "translate");
  await tick();
  expect(send.mock.calls.map(([message]) => message)).toEqual([
    expect.objectContaining({ type: TRANSLATE, text: "Article heading" }),
    expect.objectContaining({ type: TRANSLATE, text: "Role heading" }),
    expect.objectContaining({ type: TRANSLATE, text: "Nested heading" }),
    expect.objectContaining({
      type: TRANSLATE_BATCH,
      texts: ["Version 3", "Saved settings", "Next action"],
    }),
  ]);
  expect(output()).toEqual(["見出し", "見出し", "見出し", "バージョン3", "設定済み", "次へ"]);
});

it("translates text around a link as one sentence in replacement mode", async () => {
  document.body.innerHTML =
    '<article><h1>Article heading</h1><p>Read <a href="/guide">this guide</a> today</p></article>';
  const send = vi.fn(async (_message: unknown) => success());
  mount(send).toggle("replace");
  await tick();
  expect(send.mock.calls.map(([message]) => message)).toEqual(
    ["Article heading", "Read this guide today"].map((text) =>
      expect.objectContaining({ type: TRANSLATE, text }),
    ),
  );
  expect(document.querySelector("a")?.getAttribute("href")).toBe("/guide");
});

it("batches standalone link labels in replacement mode", async () => {
  document.body.innerHTML =
    '<article><h1>Article heading</h1><p><span class="sr-only">Open </span><a href="/first">First label</a></p><p><a href="/second"><em>Second label</em></a></p></article>';
  const send = vi.fn(async (message: unknown) => {
    if (isTranslationBatchRequest(message))
      return { ok: true, texts: ["最初のラベル", "次のラベル"], device: "gpu" };
    return success("見出し");
  });
  mount(send).toggle("replace");
  await tick();
  expect(send.mock.calls.map(([message]) => message)).toEqual([
    expect.objectContaining({ type: TRANSLATE, text: "Article heading" }),
    expect.objectContaining({
      type: TRANSLATE_BATCH,
      texts: ["First label", "Second label"],
    }),
  ]);
  const links = [...document.querySelectorAll("a")];
  expect(links.map((link) => link.textContent)).toEqual(["最初のラベル", "次のラベル"]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual(["/first", "/second"]);
});

it("batches short labels wrapped in inline links in below mode", async () => {
  document.body.innerHTML =
    '<article><h1>Article heading</h1><p><span class="sr-only">Open </span><a href="/first">First label</a></p><p><a href="/second"><em>Second label</em></a></p></article>';
  const send = vi.fn(async (message: unknown) => {
    if (isTranslationBatchRequest(message))
      return { ok: true, texts: ["最初のラベル", "次のラベル"], device: "gpu" };
    return success("見出し");
  });
  mount(send).toggle();
  await tick();
  expect(send.mock.calls.map(([message]) => message)).toEqual([
    expect.objectContaining({ type: TRANSLATE, text: "Article heading" }),
    expect.objectContaining({
      type: TRANSLATE_BATCH,
      texts: ["First label", "Second label"],
    }),
  ]);
  expect(output()).toEqual(["見出し", "最初のラベル", "次のラベル"]);
});

it.each(["below", "replace"] as const)(
  "keeps text beside an original heading out of short-label batches in %s mode",
  async (mode) => {
    document.body.innerHTML =
      '<article><p>Intro sentence.</p><p><a href="/first">First label</a></p><div><span role="heading">Why this CLI</span> Loose text</div><p><a href="/second">Second label</a></p></article>';
    const send = vi.fn(async (message: unknown) => {
      if (isTranslationBatchRequest(message))
        return { ok: true, texts: ["最初のラベル", "次のラベル"], device: "gpu" };
      return success("見出し");
    });
    mount(send).toggle(mode, "ja", "original");
    await tick();
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      expect.objectContaining({ type: TRANSLATE, text: "Intro sentence." }),
      expect.objectContaining({
        type: TRANSLATE_BATCH,
        texts: ["First label", "Second label"],
      }),
      expect.objectContaining({ type: TRANSLATE, text: "Loose text" }),
    ]);
  },
);

it("batches only complete inline units in scoped replacement mode", async () => {
  document.body.innerHTML =
    '<main><p>Intro sentence.</p><p><a href="/first">First label</a></p><p><a href="/second">Second label</a></p><p><span>Before</span><code>code</code><span>After</span></p></main>';
  const send = vi.fn(async (message: unknown) => {
    if (isTranslationBatchRequest(message))
      return { ok: true, texts: message.texts.map(() => "日本語"), device: "gpu" };
    return success();
  });
  const controller = createTranslationController({
    send,
    scope: { roots: "main", blocks: "p", textUnit: "inline" },
  });
  controllers.push(controller);
  controller.setEnabled(true);
  controller.toggle("replace");
  await tick();
  expect(send.mock.calls.map(([message]) => message)).toEqual([
    expect.objectContaining({ type: TRANSLATE, text: "Intro sentence." }),
    expect.objectContaining({
      type: TRANSLATE_BATCH,
      texts: ["First label", "Second label"],
    }),
    expect.objectContaining({ type: TRANSLATE, text: "Before" }),
    expect.objectContaining({ type: TRANSLATE, text: "After" }),
  ]);
});

it("streams completed numbered lines from a batch before the batch finishes", async () => {
  document.body.innerHTML =
    "<article><h1>Article heading</h1><p>Alpha source.</p><p>Beta source.</p></article>";
  let batchRequest: { sessionId: string; requestId: string } | undefined;
  let finishBatch: (result: unknown) => void = () => {};
  const send = vi.fn((message: unknown) => {
    if (isTranslationBatchRequest(message)) {
      batchRequest = message;
      return new Promise((resolve) => {
        finishBatch = resolve;
      });
    }
    return Promise.resolve(success("見出し"));
  });
  const controller = mount(send);
  controller.toggle();
  await tick();
  if (!batchRequest) throw new Error("Batch request missing");
  const first = "1. アルファ\n";
  controller.progress(batchRequest.sessionId, batchRequest.requestId, {
    kind: "text",
    text: first,
  });
  expect(output()).toEqual(["見出し", "アルファ", ""]);
  controller.progress(batchRequest.sessionId, batchRequest.requestId, {
    kind: "append",
    offset: first.length,
    text: "2. ベ",
  });
  expect(output()).toEqual(["見出し", "アルファ", ""]);
  controller.progress(batchRequest.sessionId, batchRequest.requestId, {
    kind: "append",
    offset: first.length + "2. ベ".length,
    text: "ータ\n",
  });
  expect(output()).toEqual(["見出し", "アルファ", "ベータ"]);
  finishBatch({ ok: true, texts: ["アルファ確定", "ベータ確定"], device: "gpu" });
  await tick();
  expect(output()).toEqual(["見出し", "アルファ確定", "ベータ確定"]);
});

it("commits only live batch members after one label disappears", async () => {
  document.body.innerHTML =
    "<article><h1>Article heading</h1><p>Alpha</p><p>Beta</p><p>Gamma</p></article>";
  let finish: (result: unknown) => void = () => {};
  let batchId = "";
  const send = vi.fn((message: unknown) => {
    if (isTranslationBatchRequest(message)) {
      batchId = message.requestId;
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    return Promise.resolve(success("見出し"));
  });
  mount(send).toggle();
  document.querySelector("p")!.remove();
  await tick();
  expect(
    send.mock.calls.some(
      ([message]) =>
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === CANCEL_TRANSLATION_REQUEST &&
        "requestId" in message &&
        message.requestId === batchId,
    ),
  ).toBe(false);
  finish({ ok: true, texts: ["アルファ", "ベータ", "ガンマ"], device: "gpu" });
  await tick();
  expect(output()).toEqual(["見出し", "ベータ", "ガンマ"]);
});

it("applies matching append offsets and commits the final full text without waiting for a frame", async () => {
  document.body.innerHTML = "<p>Original source.</p>";
  let request: { sessionId: string; requestId: string } | undefined;
  let finish: (result: unknown) => void = () => {};
  const controller = mount((message) => {
    if (!isTranslationRequest(message)) return Promise.resolve(undefined);
    request = message;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  controller.toggle();
  if (!request) throw new Error("Request missing");
  controller.progress(request.sessionId, request.requestId, { kind: "text", text: "前" });
  controller.progress(request.sessionId, request.requestId, {
    kind: "append",
    offset: 1,
    text: "半",
  });
  controller.progress(request.sessionId, request.requestId, {
    kind: "append",
    offset: 99,
    text: "不正",
  });
  await tick();
  expect(output()).toEqual(["前半"]);
  controller.progress(request.sessionId, request.requestId, {
    kind: "append",
    offset: 2,
    text: "途中",
  });
  finish(success("確定した全文"));
  await tick();
  expect(output()).toEqual(["確定した全文"]);
});

it("reprioritizes submitted requests after scrolling and cancels only removed source", async () => {
  document.body.innerHTML = "<p>First source.</p><p>Second source.</p>";
  const elements = [...document.querySelectorAll("p")];
  const tops = [0, 2000];
  elements.forEach((element, index) =>
    vi
      .spyOn(element, "getBoundingClientRect")
      .mockImplementation(() => new DOMRect(0, tops[index], 300, 20)),
  );
  const pending = new Map<string, { text: string; finish: (result: unknown) => void }>();
  const messages: unknown[] = [];
  const controller = mount((message) => {
    messages.push(message);
    if (!isTranslationRequest(message)) return Promise.resolve({ ok: true });
    return new Promise((finish) => pending.set(message.requestId, { text: message.text, finish }));
  });
  controller.toggle();
  const first = [...pending].find(([, value]) => value.text === "First source.")!;
  const second = [...pending].find(([, value]) => value.text === "Second source.")!;
  tops[0] = 2000;
  tops[1] = 0;
  window.dispatchEvent(new Event("scroll"));
  await tick();
  expect(messages).toContainEqual(
    expect.objectContaining({
      type: REPRIORITIZE_TRANSLATIONS,
      updates: expect.arrayContaining([
        expect.objectContaining({ requestId: second[0], distance: 0 }),
      ]),
    }),
  );
  elements[0]!.remove();
  await tick();
  expect(messages).toContainEqual(
    expect.objectContaining({ type: CANCEL_TRANSLATION_REQUEST, requestId: first[0] }),
  );
  expect(messages).not.toContainEqual(
    expect.objectContaining({ type: CANCEL_TRANSLATION_REQUEST, requestId: second[0] }),
  );
  for (const value of pending.values()) value.finish(success("完了"));
  await tick();
  expect(output()).toEqual(["完了"]);
});

it("translates added hidden-tab source and cancels stale work without waiting for animation frames", async () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  document.body.innerHTML = "<article><p>Original source.</p></article>";
  let staleId = "";
  let finishStale: (result: unknown) => void = () => {};
  const messages: unknown[] = [];
  mount((message) => {
    messages.push(message);
    if (isTranslationRequest(message) && message.text === "Added source.") {
      staleId = message.requestId;
      return new Promise((resolve) => {
        finishStale = resolve;
      });
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      message.type === CANCEL_TRANSLATION_REQUEST
    )
      finishStale({ ok: false, error: "Cancelled" });
    return Promise.resolve(success("新しい訳"));
  }).toggle();
  await tick();
  const added = document.createElement("p");
  added.textContent = "Added source.";
  document.querySelector("article")!.append(added);
  await tick();
  expect(staleId).not.toBe("");
  added.textContent = "Changed source.";
  await tick();
  expect(messages).toContainEqual(
    expect.objectContaining({ type: CANCEL_TRANSLATION_REQUEST, requestId: staleId }),
  );
  expect(output()).toEqual(["新しい訳", "新しい訳"]);
  expect(frame).not.toHaveBeenCalled();
});
