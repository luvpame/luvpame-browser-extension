import { getHeaderElement } from "./github-pr-copy";

export const DEVIN_REDIRECT_CONTAINER_ID = "github-enhancer-devin-redirect";
export const DEVIN_REDIRECT_STYLE_ID = "github-enhancer-devin-redirect-style";

interface PullRequestUrlInput {
  owner: string;
  repo: string;
  pullNumber: string;
}

export const buildDevinReviewUrl = ({ owner, repo, pullNumber }: PullRequestUrlInput): string =>
  `https://app.devin.ai/review/${owner}/${repo}/pull/${pullNumber}`;

export const buildLinearReviewUrl = ({ owner, repo, pullNumber }: PullRequestUrlInput): string =>
  `https://linear.review/${owner}/${repo}/pull/${pullNumber}/review`;

interface ReviewLinkSpec {
  key: "devin" | "linear";
  label: string;
  icon: string;
  buildHref: (context: PullRequestUrlInput) => string;
}

const DEVIN_ICON = `<svg class="review-link-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="M7 8l5 9 5-9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7" cy="7" r="2.8" fill="currentColor"/><circle cx="12" cy="17" r="2.8" fill="currentColor"/><circle cx="17" cy="7" r="2.8" fill="currentColor"/></svg>`;
const LINEAR_ICON = `<svg class="review-link-icon" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path fill="#5E6AD2" d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z"/></svg>`;

const REVIEW_LINKS: ReviewLinkSpec[] = [
  { key: "devin", label: "Devin Review", icon: DEVIN_ICON, buildHref: buildDevinReviewUrl },
  { key: "linear", label: "Linear Review", icon: LINEAR_ICON, buildHref: buildLinearReviewUrl },
];

export const getRepoRedirectContext = (url: URL): PullRequestUrlInput | null => {
  if (url.hostname !== "github.com") return null;
  const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/|$)/);
  if (!match || match[1] === "settings") return null;
  return { owner: match[1]!, repo: match[2]!, pullNumber: match[3]! };
};

const ensureStyle = (doc: Document): void => {
  if (doc.getElementById(DEVIN_REDIRECT_STYLE_ID)) {
    return;
  }

  const styleElement = doc.createElement("style");
  styleElement.id = DEVIN_REDIRECT_STYLE_ID;
  styleElement.textContent = `
    #${DEVIN_REDIRECT_CONTAINER_ID} {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      margin-left: 12px;
      vertical-align: middle;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    #${DEVIN_REDIRECT_CONTAINER_ID} a {
      appearance: none;
      box-sizing: border-box;
      min-height: 34px;
      padding: 0 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--borderColor-default, #d0d7de);
      border-radius: 6px;
      background: var(--bgColor-default, #ffffff);
      color: var(--fgColor-default, #24292f);
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      text-decoration: none;
      white-space: nowrap;
      transition:
        background 140ms ease,
        border-color 140ms ease,
        transform 140ms ease;
    }

    #${DEVIN_REDIRECT_CONTAINER_ID} a:hover {
      background: var(--bgColor-muted, #f6f8fa);
      border-color: var(--borderColor-emphasis, #818b98);
      text-decoration: none;
    }

    #${DEVIN_REDIRECT_CONTAINER_ID} a:active {
      transform: scale(0.97);
    }

    #${DEVIN_REDIRECT_CONTAINER_ID} a:focus-visible {
      outline: 2px solid var(--focus-outlineColor, #0969da);
      outline-offset: 2px;
    }

    #${DEVIN_REDIRECT_CONTAINER_ID} .review-link-icon {
      flex: none;
      margin-right: 6px;
    }

    @media (prefers-reduced-motion: reduce) {
      #${DEVIN_REDIRECT_CONTAINER_ID},
      #${DEVIN_REDIRECT_CONTAINER_ID} *,
      #${DEVIN_REDIRECT_CONTAINER_ID} *::before,
      #${DEVIN_REDIRECT_CONTAINER_ID} *::after {
        animation: none !important;
        transition: none !important;
      }
    }
  `;

  (doc.head ?? doc.body).appendChild(styleElement);
};

const createReviewLink = (doc: Document, spec: ReviewLinkSpec): HTMLAnchorElement => {
  const link = doc.createElement("a");
  link.dataset.reviewTarget = spec.key;
  link.innerHTML = spec.icon;
  link.append(spec.label);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.setAttribute("aria-label", `${spec.label}（別タブで開く）`);
  link.title = `${spec.label}（別タブで開く）`;
  return link;
};

export const ensureDevinRedirectButtons = (
  doc: Document = document,
  url: URL = new URL(window.location.href),
): boolean => {
  const context = getRepoRedirectContext(url);
  if (!context) {
    removeDevinRedirectButtons(doc);
    return false;
  }

  const headerElement = getHeaderElement(doc);
  if (!headerElement) return false;

  ensureStyle(doc);
  let container = doc.getElementById(DEVIN_REDIRECT_CONTAINER_ID);
  let changed = false;
  if (!container) {
    container = doc.createElement("span");
    container.id = DEVIN_REDIRECT_CONTAINER_ID;
    changed = true;
  }
  if (container.parentElement !== headerElement) {
    headerElement.appendChild(container);
    changed = true;
  }

  for (const child of Array.from(container.children)) {
    if (!(child instanceof HTMLAnchorElement) || !child.dataset.reviewTarget) child.remove();
  }

  for (const spec of REVIEW_LINKS) {
    let link: HTMLAnchorElement | null = container.querySelector<HTMLAnchorElement>(
      `[data-review-target="${spec.key}"]`,
    );
    if (!link) {
      link = createReviewLink(doc, spec);
      changed = true;
    }
    const index = REVIEW_LINKS.indexOf(spec);
    if (link.parentElement !== container || container.children[index] !== link) {
      container.insertBefore(link, container.children[index] ?? null);
      changed = true;
    }
    const href = spec.buildHref(context);
    if (link.href !== href) {
      link.href = href;
      changed = true;
    }
  }

  return changed;
};

export const removeDevinRedirectButtons = (doc: Document = document): void => {
  doc.getElementById(DEVIN_REDIRECT_CONTAINER_ID)?.remove();
};
