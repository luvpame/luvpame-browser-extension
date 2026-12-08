import { browser } from "wxt/browser";
import { readBatchProgress } from "./batch";
import loadingCss from "./loading.css?inline";
import selectionCss from "./selection.css?inline";
import {
  CANCEL_TRANSLATION,
  CANCEL_TRANSLATION_REQUEST,
  REPRIORITIZE_TRANSLATIONS,
  TRANSLATE,
  TRANSLATE_BATCH,
  isTranslationResult,
  isTranslationBatchResult,
  type HeadingPolicy,
  type TranslationPriority,
  type TranslationMode,
  type TargetLanguage,
  type TranslationUpdate,
  type SelectionTranslationActivation,
} from "./shared";

const OWN = "data-luvpame-translation";
const EXCLUDED = `script,style,noscript,code,pre,input,textarea,select,button,svg,canvas,iframe,nav,footer,aside,[contenteditable]:not([contenteditable="false"]),[role="navigation"],[role="menu"],[role="textbox"],[role="banner"],[role="complementary"],[hidden],[aria-hidden="true"],[${OWN}]`;
const PAGE_EXCLUDED = `${EXCLUDED},header,figure,label,.not-prose,.notranslate,.sr-only:not(.not-sr-only),.visually-hidden:not(.not-visually-hidden),.screen-reader-only,[translate="no"],[role="img"],[role="application"],[role="dialog"],[role="toolbar"]`;
const BLOCKS = 'p,[data-as="p"],h1,h2,h3,h4,h5,h6,li,blockquote,td,th,dt,dd,figcaption,div';
const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
// 見出しで段落の切り方を変えると、見出しの横にある地の文まで新たに訳すため、段落を選んだ後の文字列からだけ外す。
const PAGE_EXCLUDED_WITH_HEADINGS = `${PAGE_EXCLUDED},${HEADINGS}`;
const english = (text: string) => /[A-Za-z]{2,}/.test(text);
const sourceText = (element: Element, excluded = PAGE_EXCLUDED) => {
  if (!element.querySelector(excluded))
    return element.textContent?.trim().replace(/\s+/g, " ") ?? "";
  const walker = element.ownerDocument.createTreeWalker(
    element,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) => {
        if (node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(excluded))
          return NodeFilter.FILTER_REJECT;
        return node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    },
  );
  let text = "";
  while (walker.nextNode()) text += walker.currentNode.textContent ?? "";
  return text.trim().replace(/\s+/g, " ");
};

export function splitTranslationText(text: string): string[] {
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining.length > 1200) {
    const prefix = remaining.slice(0, 1200);
    const sentence = Math.max(
      prefix.lastIndexOf(". "),
      prefix.lastIndexOf("? "),
      prefix.lastIndexOf("! "),
      prefix.lastIndexOf("\n"),
    );
    const space = prefix.lastIndexOf(" ");
    let end = sentence > 600 ? sentence + 1 : space > 600 ? space : 1200;
    if (/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(remaining.slice(end - 1, end + 1))) end -= 1;
    chunks.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function articleParagraphs(doc: Document): Element[] {
  const roots = (selector: string) => {
    const found = Array.from(doc.querySelectorAll(selector)).filter(
      (element) => !element.closest(PAGE_EXCLUDED),
    );
    return found.filter((root) => !found.some((other) => other !== root && other.contains(root)));
  };
  const body = roots('[itemprop~="articleBody"],article[itemprop~="text"]');
  if (body.length) return body.flatMap((root) => paragraphs(root));
  const main = roots('main,[role="main"]').flatMap((root) => paragraphs(root));
  const articles = roots('main article,[role="main"] article');
  const inArticles = main.filter((element) =>
    articles.some((article) => article.contains(element)),
  );
  // 本文を article の外に置き、著者紹介や関連記事のカードだけを article にするサイトがある。
  if (inArticles.length && inArticles.length * 2 >= main.length) return inArticles;
  if (main.length) return main;
  const standalone = roots("article");
  return (standalone.length ? standalone : [doc.body]).flatMap((root) => paragraphs(root));
}

function paragraphs(root: Element, blocks = BLOCKS): Element[] {
  const candidates = [root, ...root.querySelectorAll(blocks)].filter(
    (element) => element.matches(blocks) && !element.closest(PAGE_EXCLUDED),
  );
  const nonLeaf = new Set<Element>();
  const ancestors: Element[] = [];
  for (const element of candidates) {
    while (ancestors.length && !ancestors.at(-1)!.contains(element)) ancestors.pop();
    const parent = ancestors.at(-1);
    if (parent) nonLeaf.add(parent);
    ancestors.push(element);
  }
  return candidates.filter((element) => !nonLeaf.has(element) && sourceText(element).length > 0);
}

type Send = (message: unknown) => Promise<unknown>;

type Output = { host: HTMLElement; output: HTMLElement };
type Candidate = {
  element: Element;
  nodes?: Text[];
  text: string;
  coversBlockText: boolean;
};
type Entry = {
  text: string;
  element: Element;
  coversBlockText: boolean;
  state: "queued" | "running" | "done";
} & (
  | ({ mode: "below" } & Output)
  | {
      mode: "replace";
      unit: "node" | "inline";
      node: Text;
      original: string;
      hidden: Text[];
      originals: string[];
      applied: string | undefined;
      error: Output | undefined;
    }
);

export function createTranslationController({
  doc = document,
  send = (message) => browser.runtime.sendMessage(message),
  scope,
}: {
  doc?: Document;
  send?: Send;
  scope?: { roots: string; blocks: string; textUnit?: "inline" };
} = {}) {
  const win = doc.defaultView;
  if (!win) throw new Error("ページが見つかりません。");
  let enabled = false;
  let active:
    | { mode: TranslationMode; target: TargetLanguage; headings: HeadingPolicy }
    | undefined;
  let generation = 0;
  let sessionId = "";
  let runningGeneration: number | undefined;
  const entries = new Map<Element | Text, Entry>();
  let selectionSession = "";
  let selectionText = "";
  let selectionHost: HTMLElement | undefined;
  let selectionAnchor: { x: number; y: number } | undefined;
  let selectionActivation: SelectionTranslationActivation = "button";
  let selecting = false;
  let firstPageRequest = true;
  let renderFrame: number | undefined;
  let positionFrame: number | undefined;
  let refreshFrame: number | undefined;
  const renders = new Map<Entry, { text: string; current: () => boolean }>();
  const inlineOutputs = new WeakSet<Text>();

  const discardRender = (entry: Entry) => {
    renders.delete(entry);
    if (!renders.size && renderFrame !== undefined) {
      win.cancelAnimationFrame?.(renderFrame);
      renderFrame = undefined;
    }
  };
  const viewportDistance = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return Math.min(
      1e7,
      Math.max(
        0,
        -rect.bottom,
        rect.top - win.innerHeight,
        -rect.right,
        rect.left - win.innerWidth,
      ),
    );
  };

  const requests = new Map<
    string,
    {
      sessionId: string;
      current: () => boolean;
      distance: () => number;
      lastDistance: number;
      update: (value: TranslationUpdate) => void;
    }
  >();
  const cancel = (id: string) => {
    if (id) void send({ type: CANCEL_TRANSLATION, sessionId: id }).catch(() => {});
  };
  const translate = async (
    text: string,
    id: string,
    current: () => boolean,
    output: (text: string) => void,
    priority: TranslationPriority,
    target: TargetLanguage,
    distance: () => number = () => 0,
  ) => {
    const chunks = splitTranslationText(text);
    const parts = chunks.map(() => ({ text: "", done: false }));
    let next = 0;
    let failed = false;
    const publish = () => {
      const visible: string[] = [];
      for (const part of parts) {
        if (part.done || part.text) visible.push(part.text);
        if (!part.done) break;
      }
      output(visible.join("\n"));
    };
    const worker = async () => {
      while (next < chunks.length && !failed && current()) {
        const index = next++;
        const part = parts[index]!;
        const requestId = crypto.randomUUID();
        requests.set(requestId, {
          sessionId: id,
          current,
          distance,
          lastDistance: distance(),
          update: (value) => {
            if (failed || !current()) return;
            if (value.kind === "text") {
              part.text = value.text;
              publish();
            } else if (value.kind === "append" && part.text.length === value.offset) {
              part.text += value.text;
              publish();
            }
          },
        });
        try {
          const result = await send({
            type: TRANSLATE,
            text: chunks[index],
            target,
            sessionId: id,
            requestId,
            priority,
            viewportDistance: distance(),
          });
          if (failed || !current()) return;
          if (!isTranslationResult(result)) throw new Error("翻訳の応答を読み取れませんでした。");
          if (!result.ok) throw new Error(result.error);
          part.text = result.text;
          part.done = true;
          publish();
        } catch (error) {
          failed = true;
          throw error;
        } finally {
          requests.delete(requestId);
        }
      }
    };
    await Promise.all([worker(), worker()]);
    if (!current()) return undefined;
    return parts.map((part) => part.text).join("\n");
  };
  const createSkeleton = (lines: number) => {
    const skeleton = doc.createElement("span");
    skeleton.className = "skeleton";
    skeleton.setAttribute("aria-hidden", "true");
    for (let index = 0; index < lines; index += 1) skeleton.append(doc.createElement("span"));
    return skeleton;
  };
  const createOutput = (element: Element) => {
    const host = doc.createElement("div");
    host.setAttribute(OWN, "");
    host.setAttribute("aria-busy", "true");
    host.style.cssText =
      "all:initial;display:block;box-sizing:border-box;color:inherit;margin:0.35em 0 0.75em;";
    const original = win.getComputedStyle(element);
    for (const property of [
      "font-family",
      "font-size",
      "font-weight",
      "font-style",
      "line-height",
      "letter-spacing",
      "text-align",
    ]) {
      host.style.setProperty(property, original.getPropertyValue(property));
    }
    const shadow = host.attachShadow({ mode: "open" });
    const style = doc.createElement("style");
    style.textContent = loadingCss;
    const indicator = doc.createElement("span");
    indicator.className = "translation-indicator";
    indicator.setAttribute("role", "status");
    indicator.setAttribute("aria-label", "翻訳中");
    const card = doc.createElement("div");
    card.className = "translation-card";
    const output = doc.createElement("div");
    output.setAttribute("data-translation-text", "");
    output.lang = "ja";
    output.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;";
    output.append(createSkeleton(2));
    card.append(output);
    shadow.append(style, indicator, card);
    return { host, output };
  };
  const placeOutput = (element: Element, host: HTMLElement) => {
    if (element.matches("td,th,li,dt,dd")) {
      if (element.lastChild !== host) element.append(host);
      return;
    }
    const parent = element.parentElement;
    const grid = parent && win.getComputedStyle(parent).display.includes("grid");
    if (grid) {
      const original = win.getComputedStyle(element);
      host.style.gridColumn = original.gridColumn;
      host.style.justifySelf = original.justifySelf;
      host.style.maxWidth = original.maxWidth;
      host.style.width = "100%";
    } else {
      host.style.gridColumn = "";
      host.style.justifySelf = "";
      host.style.maxWidth = "";
      host.style.width = "";
    }
    if (element.nextSibling !== host) element.after(host);
  };
  const textExcluded = () =>
    active?.headings === "original" ? PAGE_EXCLUDED_WITH_HEADINGS : PAGE_EXCLUDED;
  const unchanged = (entry: Entry) => {
    if (entry.mode === "below") return sourceText(entry.element, textExcluded()) === entry.text;
    const inactiveText = entry.unit === "inline" ? "" : entry.original;
    const errorWithoutOutput =
      entry.unit === "inline" && entry.error !== undefined && !entry.element.contains(entry.node);
    if (
      !errorWithoutOutput &&
      (!entry.element.contains(entry.node) ||
        !entry.node.parentElement ||
        entry.node.parentElement.closest(textExcluded()) ||
        entry.node.data !== (entry.applied ?? inactiveText))
    )
      return false;
    if (entry.unit === "node") return true;
    return entry.hidden.every(
      (node, index) =>
        entry.element.contains(node) &&
        !!node.parentElement &&
        !node.parentElement.closest(textExcluded()) &&
        node.data === (entry.applied === undefined ? entry.originals[index] : ""),
    );
  };
  const restore = (entry: Entry) => {
    discardRender(entry);
    if (entry.mode === "below") entry.host.remove();
    else {
      if (entry.unit === "node") {
        if (entry.node.data === entry.applied) entry.node.data = entry.original;
      } else {
        entry.hidden.forEach((node, index) => {
          const inactiveText = entry.applied === undefined ? entry.originals[index] : "";
          if (node.data === inactiveText) node.data = entry.originals[index]!;
        });
        entry.node.remove();
      }
      entry.applied = undefined;
      entry.error?.host.remove();
      entry.error = undefined;
    }
  };
  const showText = (entry: Entry, text: string) => {
    if (entry.mode === "below") entry.output.textContent = text;
    else if (text.trim()) {
      const leading = entry.original.match(/^\s*/)?.[0] ?? "";
      const trailing = entry.original.match(/\s*$/)?.[0] ?? "";
      entry.applied = `${leading}${text.trim()}${trailing}`;
      entry.node.data = entry.applied;
      if (entry.unit === "inline")
        entry.hidden.forEach((node) => {
          node.data = "";
        });
    }
  };
  const queueText = (entry: Entry, text: string, current: () => boolean) => {
    const first = entry.mode === "below" ? !entry.output.textContent : entry.applied === undefined;
    if (first || typeof win.requestAnimationFrame !== "function") {
      showText(entry, text);
      return;
    }
    renders.set(entry, { text, current });
    renderFrame ??= win.requestAnimationFrame(() => {
      renderFrame = undefined;
      const updates = [...renders];
      renders.clear();
      for (const [pendingEntry, update] of updates)
        if (update.current()) showText(pendingEntry, update.text);
    });
  };
  const updatePositions = () => {
    positionFrame = undefined;
    const updates = new Map<string, { requestId: string; distance: number }[]>();
    for (const [requestId, request] of requests) {
      if (!request.current()) {
        requests.delete(requestId);
        void send({
          type: CANCEL_TRANSLATION_REQUEST,
          sessionId: request.sessionId,
          requestId,
        }).catch(() => {});
        continue;
      }
      const distance = request.distance();
      if (distance === request.lastDistance) continue;
      request.lastDistance = distance;
      const sessionUpdates = updates.get(request.sessionId) ?? [];
      sessionUpdates.push({ requestId, distance });
      updates.set(request.sessionId, sessionUpdates);
    }
    for (const [id, sessionUpdates] of updates)
      void send({
        type: REPRIORITIZE_TRANSLATIONS,
        sessionId: id,
        updates: sessionUpdates.slice(0, 64),
      }).catch(() => {});
  };
  const currentEntry = (key: Element | Text, entry: Entry, epoch: number) =>
    !!active &&
    epoch === generation &&
    key.isConnected &&
    entries.get(key) === entry &&
    unchanged(entry);
  const failEntry = (entry: Entry, error: unknown) => {
    discardRender(entry);
    const message = error instanceof Error ? error.message : "翻訳に失敗しました。";
    if (entry.mode === "below") entry.output.textContent = message;
    else {
      restore(entry);
      entry.error = createOutput(entry.element);
      entry.error.output.textContent = message;
      placeOutput(entry.element, entry.error.host);
    }
  };
  const finishEntry = (entry: Entry) => {
    discardRender(entry);
    entry.state = "done";
    const output = entry.mode === "below" ? entry : entry.error;
    output?.host.setAttribute("aria-busy", "false");
  };
  const batchLabel = (entry: Entry) =>
    entry.text.length <= 640 &&
    !/[\r\n]/.test(entry.text) &&
    !entry.element.closest(HEADINGS) &&
    entry.coversBlockText;
  const pump = async () => {
    if (runningGeneration === generation || !active) return;
    const epoch = generation;
    runningGeneration = epoch;
    const id = sessionId;
    const target = active.target;
    const tasks = new Set<Promise<void>>();
    const processEntry = async (key: Element | Text, entry: Entry) => {
      entry.state = "running";
      const current = () => currentEntry(key, entry, epoch);
      try {
        const text = await translate(
          entry.text,
          id,
          current,
          (text) => {
            queueText(entry, text, current);
          },
          "page",
          target,
          () => viewportDistance(entry.element),
        );
        discardRender(entry);
        if (current() && text !== undefined) showText(entry, text);
      } catch (error) {
        if (current()) failEntry(entry, error);
      } finally {
        finishEntry(entry);
        updatePositions();
      }
    };
    const processBatch = async (batch: [Element | Text, Entry][]) => {
      const requestId = crypto.randomUUID();
      for (const [, entry] of batch) entry.state = "running";
      const current = () => batch.some(([key, entry]) => currentEntry(key, entry, epoch));
      const distance = () =>
        Math.min(
          1e7,
          ...batch
            .filter(([key, entry]) => currentEntry(key, entry, epoch))
            .map(([, entry]) => viewportDistance(entry.element)),
        );
      let streamed = "";
      const shown = new Set<number>();
      const publishBatchProgress = (update: TranslationUpdate) => {
        if (update.kind === "text") streamed = update.text;
        else if (update.kind === "append" && streamed.length === update.offset)
          streamed += update.text;
        else return;
        for (const row of readBatchProgress(
          streamed,
          batch.map(([, entry]) => entry.text),
        )) {
          if (shown.has(row.index)) continue;
          const member = batch[row.index];
          if (!member) continue;
          shown.add(row.index);
          const [memberKey, memberEntry] = member;
          queueText(memberEntry, row.text, () => currentEntry(memberKey, memberEntry, epoch));
        }
      };
      requests.set(requestId, {
        sessionId: id,
        current,
        distance,
        lastDistance: distance(),
        update: publishBatchProgress,
      });
      try {
        const result = await send({
          type: TRANSLATE_BATCH,
          texts: batch.map(([, entry]) => entry.text),
          target,
          sessionId: id,
          requestId,
          priority: "page",
          viewportDistance: distance(),
        });
        if (!current()) return;
        if (!isTranslationBatchResult(result))
          throw new Error("翻訳の応答を読み取れませんでした。");
        if (!result.ok) throw new Error(result.error);
        if (result.texts.length !== batch.length)
          throw new Error("翻訳結果の件数が一致しませんでした。");
        batch.forEach(([key, entry], index) => {
          if (currentEntry(key, entry, epoch)) showText(entry, result.texts[index]!);
        });
      } catch (error) {
        for (const [key, entry] of batch)
          if (currentEntry(key, entry, epoch)) failEntry(entry, error);
      } finally {
        requests.delete(requestId);
        for (const [, entry] of batch) finishEntry(entry);
        updatePositions();
      }
    };
    try {
      while (active && epoch === generation) {
        // 応答待ちで次の波が欠けないよう、実行2件に加えて次の2件を先読みする。
        while (tasks.size < 4) {
          const ordered = Array.from(entries)
            .filter(([, entry]) => entry.state === "queued")
            .map(([key, entry]) => ({ key, entry, distance: viewportDistance(entry.element) }))
            .sort((a, b) => {
              return (
                a.distance - b.distance ||
                (a.entry.element === b.entry.element
                  ? 0
                  : a.entry.element.compareDocumentPosition(b.entry.element) &
                      win.Node.DOCUMENT_POSITION_FOLLOWING
                    ? -1
                    : 1)
              );
            });
          const next = ordered[0];
          if (!next) break;
          const { key: element, entry } = next;
          const batch: [Element | Text, Entry][] = [[element, entry]];
          if (!firstPageRequest && batchLabel(entry)) {
            let characters = entry.text.length;
            let tokens = Math.ceil(entry.text.length / 4) + 8;
            for (const candidate of ordered.slice(1)) {
              const text = candidate.entry.text;
              const estimate = Math.ceil(text.length / 4) + 8;
              if (batch.length === 4) break;
              if (
                candidate.entry.mode !== entry.mode ||
                !batchLabel(candidate.entry) ||
                characters + text.length > 1200 ||
                tokens + estimate > 160
              )
                continue;
              batch.push([candidate.key, candidate.entry]);
              characters += text.length;
              tokens += estimate;
            }
          }
          firstPageRequest = false;
          const task = batch.length > 1 ? processBatch(batch) : processEntry(element, entry);
          tasks.add(task);
          void task.finally(() => tasks.delete(task));
        }
        if (!tasks.size) break;
        await Promise.race(tasks);
      }
    } finally {
      if (runningGeneration === epoch) {
        runningGeneration = undefined;
        if (active && Array.from(entries.values()).some((entry) => entry.state === "queued"))
          void pump();
      }
    }
  };
  const inlineTextUnits = (element: Element) => {
    const units: Text[][] = [];
    let unit: Text[] = [];
    const flush = () => {
      if (unit.length) units.push(unit);
      unit = [];
    };
    const walker = doc.createTreeWalker(element, win.NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!(node instanceof win.Text)) continue;
      if (
        !node.parentElement ||
        node.parentElement.closest(textExcluded()) ||
        inlineOutputs.has(node)
      )
        flush();
      else unit.push(node);
    }
    flush();
    return units;
  };
  const sameTextUnit = (candidate: Candidate, entry: Entry) => {
    if (entry.mode === "below") return true;
    if (entry.unit === "node") return !candidate.nodes;
    return (
      !!candidate.nodes &&
      candidate.nodes.length === entry.hidden.length &&
      candidate.nodes.every((node, index) => node === entry.hidden[index])
    );
  };
  const refresh = () => {
    if (!active) return;
    const originalText = new Map<Text, string>();
    for (const entry of entries.values()) {
      if (entry.mode === "below") continue;
      if (entry.unit === "node") {
        if (entry.applied !== undefined && entry.node.data === entry.applied)
          originalText.set(entry.node, entry.original);
      } else {
        entry.hidden.forEach((node, index) => {
          const inactiveText = entry.applied === undefined ? entry.originals[index] : "";
          if (node.data === inactiveText) originalText.set(node, entry.originals[index]!);
        });
      }
    }
    const textData = (node: Text) => originalText.get(node) ?? node.data;
    const candidates = new Map<Element | Text, Candidate>();
    const blocks = scope
      ? Array.from(doc.querySelectorAll(scope.roots)).flatMap((root) =>
          paragraphs(root, scope.blocks),
        )
      : articleParagraphs(doc);
    const excluded = textExcluded();
    const permanentOnly = excluded === PAGE_EXCLUDED;
    for (const element of blocks) {
      if (active.headings === "original" && element.closest(HEADINGS)) continue;
      if (active.mode === "below") {
        const text = sourceText(element, excluded);
        if (english(text))
          candidates.set(element, {
            element,
            text,
            coversBlockText: permanentOnly || text === sourceText(element),
          });
      } else {
        const units = inlineTextUnits(element);
        const texts = units.map((nodes) => nodes.map((node) => textData(node)).join(""));
        const wholeText = permanentOnly ? texts.join("").trim() : sourceText(element);
        const alwaysInline = scope?.textUnit === "inline";
        for (const [index, nodes] of units.entries()) {
          const first = nodes[0];
          if (!first) continue;
          const text = texts[index]!;
          const coversBlockText = units.length === 1 && text.trim() === wholeText;
          candidates.set(
            first,
            !alwaysInline && nodes.length === 1
              ? { element, text, coversBlockText }
              : { element, nodes, text, coversBlockText },
          );
        }
      }
    }
    for (const [key, entry] of entries) {
      const candidate = candidates.get(key);
      if (
        !candidate ||
        candidate.element !== entry.element ||
        !sameTextUnit(candidate, entry) ||
        !unchanged(entry)
      ) {
        restore(entry);
        entries.delete(key);
      } else {
        entry.coversBlockText = candidate.coversBlockText;
        if (entry.mode === "below") placeOutput(entry.element, entry.host);
      }
    }
    for (const [key, candidate] of candidates) {
      if (entries.has(key)) continue;
      const element = candidate.element;
      if (active.mode === "below") {
        const entry: Entry = {
          mode: active.mode,
          element,
          text: candidate.text,
          coversBlockText: candidate.coversBlockText,
          ...createOutput(element),
          state: "queued",
        };
        entries.set(key, entry);
        placeOutput(element, entry.host);
      } else if (key instanceof win.Text && english(candidate.text)) {
        if (candidate.nodes) {
          const output = doc.createTextNode("");
          const first = candidate.nodes[0]!;
          let reference: Node = first;
          while (reference.parentNode && reference.parentNode !== element)
            reference = reference.parentNode;
          element.insertBefore(output, reference);
          inlineOutputs.add(output);
          entries.set(key, {
            mode: active.mode,
            unit: "inline",
            element,
            node: output,
            original: candidate.text,
            hidden: candidate.nodes,
            originals: candidate.nodes.map((node) => node.data),
            text: candidate.text.trim(),
            coversBlockText: candidate.coversBlockText,
            applied: undefined,
            error: undefined,
            state: "queued",
          });
        } else {
          entries.set(key, {
            mode: active.mode,
            unit: "node",
            element,
            node: key,
            original: key.data,
            hidden: [],
            originals: [],
            text: key.data.trim(),
            coversBlockText: candidate.coversBlockText,
            applied: undefined,
            error: undefined,
            state: "queued",
          });
        }
      }
    }
    updatePositions();
    void pump();
  };
  const observer = new win.MutationObserver(() => {
    if (doc.hidden || typeof win.requestAnimationFrame !== "function") refresh();
    else
      refreshFrame ??= win.requestAnimationFrame(() => {
        refreshFrame = undefined;
        refresh();
      });
  });
  const closeSelection = () => {
    cancel(selectionSession);
    selectionSession = "";
    selectionText = "";
    selectionHost?.remove();
    selectionHost = undefined;
  };
  const positionSelection = () => {
    if (!selectionHost || !selectionAnchor) return;
    const { width, height } = selectionHost.getBoundingClientRect();
    const { x, y } = selectionAnchor;
    const left = Math.max(8, Math.min(x + 10, win.innerWidth - width - 8));
    const top = y + 12 + height <= win.innerHeight - 8 ? y + 12 : y - height - 12;
    selectionHost.style.left = `${left}px`;
    selectionHost.style.top = `${Math.max(8, Math.min(top, win.innerHeight - height - 8))}px`;
  };
  const onSelection = (anchor?: { x: number; y: number }) => {
    if (scope || !enabled || selecting) return;
    const selection = doc.getSelection();
    const text = selection?.toString().trim() ?? "";
    if (!text && selectionHost?.contains(doc.activeElement)) return;
    if (text === selectionText) return;
    closeSelection();
    if (!selection || selection.isCollapsed || !english(text) || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const container = range.commonAncestorContainer;
    const element = container instanceof Element ? container : container.parentElement;
    if (!element || element.closest(EXCLUDED)) return;
    const fragment = range.cloneContents();
    if (fragment.querySelector(EXCLUDED)) return;
    selectionText = text;
    const rect = range.getBoundingClientRect();
    selectionAnchor = anchor ?? { x: rect.left, y: rect.bottom };
    const host = doc.createElement("div");
    host.setAttribute(OWN, "selection");
    host.style.cssText =
      "all:initial;color-scheme:light dark;position:fixed;z-index:2147483647;max-width:calc(100vw - 16px);";
    const shadow = host.attachShadow({ mode: "open" });
    const style = doc.createElement("style");
    style.textContent = `${loadingCss}\n${selectionCss}`;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "trigger";
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 8 6 6m-7 0 6-6 2-3M2 5h12M7 2h1m14 20-5-11-5 11m2-4h6"/></svg>';
    button.setAttribute("aria-label", "選択した文章を日本語に翻訳");
    button.addEventListener("mousedown", (event) => event.preventDefault());
    const startSelectionTranslation = () => {
      const id = crypto.randomUUID();
      selectionSession = id;
      const panel = doc.createElement("div");
      panel.className = "panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "選択した文章の翻訳");
      panel.setAttribute("aria-busy", "true");
      const close = doc.createElement("button");
      close.type = "button";
      close.className = "close";
      close.setAttribute("aria-label", "閉じる");
      close.innerHTML =
        '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg>';
      const header = doc.createElement("div");
      header.className = "header";
      const title = doc.createElement("span");
      title.className = "title";
      title.textContent = "翻訳";
      const language = doc.createElement("span");
      language.className = "language";
      language.textContent = "日本語";
      header.append(title, language, close);
      close.addEventListener("click", closeSelection);
      const output = doc.createElement("div");
      output.className = "text";
      output.lang = "ja";
      output.setAttribute("role", "status");
      output.setAttribute("aria-label", "翻訳中");
      output.append(createSkeleton(3));
      const indicator = doc.createElement("span");
      indicator.className = "translation-indicator";
      indicator.setAttribute("aria-hidden", "true");
      panel.append(header, indicator, output);
      button.replaceWith(panel);
      positionSelection();
      close.focus({ preventScroll: true });
      void translate(
        text,
        id,
        () => selectionSession === id,
        (text) => {
          output.textContent = text;
          positionSelection();
        },
        "selection",
        "ja",
      )
        .then((result) => {
          if (selectionSession === id && result !== undefined) output.textContent = result;
        })
        .catch((error) => {
          if (selectionSession === id)
            output.textContent = error instanceof Error ? error.message : "翻訳に失敗しました。";
        })
        .finally(() => {
          if (selectionSession === id) {
            panel.setAttribute("aria-busy", "false");
            output.removeAttribute("aria-label");
            positionSelection();
          }
        });
    };
    button.addEventListener("click", startSelectionTranslation);
    shadow.append(style, button);
    selectionHost = host;
    doc.documentElement.append(host);
    positionSelection();
    if (selectionActivation === "immediate") startSelectionTranslation();
  };
  const onSelectionChange = () => onSelection();
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || (selectionHost && event.composedPath().includes(selectionHost)))
      return;
    selecting = true;
    closeSelection();
  };
  const onMouseUp = (event: MouseEvent) => {
    if (event.button !== 0 || !selecting) return;
    selecting = false;
    onSelection({ x: event.clientX, y: event.clientY });
  };
  const reset = () => {
    selecting = false;
    active = undefined;
    generation += 1;
    cancel(sessionId);
    sessionId = "";
    observer.disconnect();
    firstPageRequest = true;
    if (positionFrame !== undefined) win.cancelAnimationFrame?.(positionFrame);
    if (refreshFrame !== undefined) win.cancelAnimationFrame?.(refreshFrame);
    positionFrame = undefined;
    refreshFrame = undefined;
    entries.forEach(restore);
    entries.clear();
    closeSelection();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && selectionHost) {
      closeSelection();
      event.preventDefault();
    }
  };
  const onViewportChange = () => {
    if (selectionSession) positionSelection();
    else closeSelection();
    if (!active || !requests.size || positionFrame !== undefined) return;
    if (typeof win.requestAnimationFrame !== "function") updatePositions();
    else positionFrame = win.requestAnimationFrame(updatePositions);
  };
  const onVisibilityChange = () => {
    if (!doc.hidden || refreshFrame === undefined) return;
    win.cancelAnimationFrame?.(refreshFrame);
    refreshFrame = undefined;
    refresh();
  };
  doc.addEventListener("selectionchange", onSelectionChange);
  doc.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("keydown", onKey);
  doc.addEventListener("visibilitychange", onVisibilityChange);
  win.addEventListener("scroll", onViewportChange, true);
  win.addEventListener("resize", onViewportChange);
  return {
    setEnabled(value: boolean) {
      enabled = value;
      if (!value) reset();
    },
    setSelectionActivation(value: SelectionTranslationActivation) {
      selectionActivation = value;
    },
    toggle(
      nextMode: TranslationMode = "below",
      nextTarget: TargetLanguage = "ja",
      nextHeadings: HeadingPolicy = "translate",
    ) {
      if (!enabled) return { ok: false, error: "翻訳はOFFです。" };
      const stop =
        active?.mode === nextMode &&
        active.target === nextTarget &&
        active.headings === nextHeadings;
      reset();
      if (!stop) {
        active = { mode: nextMode, target: nextTarget, headings: nextHeadings };
        sessionId = crypto.randomUUID();
        observer.observe(doc.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            "hidden",
            "aria-hidden",
            "contenteditable",
            "itemprop",
            "role",
            "translate",
            "class",
          ],
        });
        refresh();
      }
      return { ok: true, active: !!active };
    },
    progress(id: string, requestId: string, update: TranslationUpdate) {
      const request = requests.get(requestId);
      if (request?.sessionId === id) request.update(update);
    },
    reset,
    dispose() {
      reset();
      doc.removeEventListener("selectionchange", onSelectionChange);
      doc.removeEventListener("mousedown", onMouseDown, true);
      doc.removeEventListener("mouseup", onMouseUp, true);
      doc.removeEventListener("keydown", onKey);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      win.removeEventListener("scroll", onViewportChange, true);
      win.removeEventListener("resize", onViewportChange);
    },
  };
}
