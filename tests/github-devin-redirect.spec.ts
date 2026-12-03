import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEVIN_REDIRECT_CONTAINER_ID,
  ensureDevinRedirectButtons,
  removeDevinRedirectButtons,
} from "../lib/github-devin-redirect";

const writePrHeader = () => {
  document.body.innerHTML = `
    <main>
      <div id="partial-discussion-header">
        <h1><bdi>Add preview support</bdi> <span>#123</span></h1>
      </div>
    </main>
  `;
};

const links = () => [
  ...document.querySelectorAll<HTMLAnchorElement>(`#${DEVIN_REDIRECT_CONTAINER_ID} a`),
];

describe("github-devin-redirect", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
    writePrHeader();
  });

  it("shows accessible Devin and Linear review links in the PR header", () => {
    const url = new URL("https://github.com/luvpame/demo/pull/123/files");
    expect(ensureDevinRedirectButtons(document, url)).toBe(true);
    expect(ensureDevinRedirectButtons(document, url)).toBe(false);

    const container = document.getElementById(DEVIN_REDIRECT_CONTAINER_ID)!;
    expect(document.querySelectorAll(`#${DEVIN_REDIRECT_CONTAINER_ID}`)).toHaveLength(1);
    expect(container.parentElement?.tagName).toBe("H1");
    expect(links().map((link) => link.textContent)).toEqual(["Devin Review", "Linear Review"]);
    expect(links().map((link) => link.href)).toEqual([
      "https://app.devin.ai/review/luvpame/demo/pull/123",
      "https://linear.review/luvpame/demo/pull/123/review",
    ]);
    for (const link of links()) {
      expect(link.target).toBe("_blank");
      expect(link.rel).toContain("noopener");
      expect(link.getAttribute("aria-label")).toBe(`${link.textContent}（別タブで開く）`);
    }
  });

  it("shows visible service icons inline without changing the link labels", () => {
    ensureDevinRedirectButtons(document, new URL("https://github.com/luvpame/demo/pull/123"));

    const [devinLink, linearLink] = links();
    if (!devinLink || !linearLink) throw new Error("expected both review links");
    expect(devinLink.textContent).toBe("Devin Review");
    expect(linearLink.textContent).toBe("Linear Review");
    expect(devinLink.getAttribute("aria-label")).toBe("Devin Review（別タブで開く）");
    expect(linearLink.getAttribute("aria-label")).toBe("Linear Review（別タブで開く）");

    const icons = [devinLink, linearLink].map((link) => {
      const icon = link.querySelector<SVGSVGElement>("svg");
      if (!icon) throw new Error("expected each review link to contain an inline SVG icon");
      return icon;
    });

    for (const icon of icons) {
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.hasAttribute("hidden")).toBe(false);
      expect(icon.getAttribute("viewBox")).toBeTruthy();
      expect(Number(icon.getAttribute("width"))).toBeGreaterThan(0);
      expect(Number(icon.getAttribute("height"))).toBeGreaterThan(0);
      expect(icon.childElementCount).toBeGreaterThan(0);
    }
    expect(icons[0]!.outerHTML).toContain("currentColor");
    expect(icons[1]!.outerHTML).toContain("#5E6AD2");
    expect(icons[0]!.outerHTML).not.toBe(icons[1]!.outerHTML);
  });

  it("does not mutate the header when the current links are already present", async () => {
    const url = new URL("https://github.com/luvpame/demo/pull/123");
    ensureDevinRedirectButtons(document, url);
    const onMutation = vi.fn();
    const observer = new MutationObserver(onMutation);
    observer.observe(document.documentElement, { childList: true, subtree: true });

    expect(ensureDevinRedirectButtons(document, url)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onMutation).not.toHaveBeenCalled();
    observer.disconnect();
  });

  it("updates both destinations when navigating between PRs", () => {
    ensureDevinRedirectButtons(document, new URL("https://github.com/luvpame/demo/pull/123"));
    expect(
      ensureDevinRedirectButtons(document, new URL("https://github.com/other/repo/pull/456")),
    ).toBe(true);
    expect(links().map((link) => link.href)).toEqual([
      "https://app.devin.ai/review/other/repo/pull/456",
      "https://linear.review/other/repo/pull/456/review",
    ]);
  });

  it("waits for the PR header instead of floating the links over the page", () => {
    document.body.innerHTML = "<main></main>";
    expect(
      ensureDevinRedirectButtons(document, new URL("https://github.com/luvpame/demo/pull/123")),
    ).toBe(false);
    expect(document.getElementById(DEVIN_REDIRECT_CONTAINER_ID)).toBeNull();

    writePrHeader();
    expect(
      ensureDevinRedirectButtons(document, new URL("https://github.com/luvpame/demo/pull/123")),
    ).toBe(true);
    expect(document.getElementById(DEVIN_REDIRECT_CONTAINER_ID)?.parentElement?.tagName).toBe("H1");
  });

  it.each([
    "https://github.com/luvpame/demo",
    "https://github.com/luvpame/demo/issues/123",
    "https://github.com/luvpame/demo/pulls",
    "https://github.com/luvpame/demo/pull/new",
    "https://github.com/luvpame/demo/pull/123abc",
    "https://github.com/settings/profile",
    "https://example.com/luvpame/demo/pull/123",
  ])("removes the links outside PR pages: %s", (url) => {
    ensureDevinRedirectButtons(document, new URL("https://github.com/luvpame/demo/pull/123"));
    expect(ensureDevinRedirectButtons(document, new URL(url))).toBe(false);
    expect(document.getElementById(DEVIN_REDIRECT_CONTAINER_ID)).toBeNull();
  });

  it("removes the links when disabled", () => {
    ensureDevinRedirectButtons(document, new URL("https://github.com/luvpame/demo/pull/123"));
    removeDevinRedirectButtons(document);
    expect(document.getElementById(DEVIN_REDIRECT_CONTAINER_ID)).toBeNull();
  });
});
