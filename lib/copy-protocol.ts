export const COPY_REQUEST = "luvpame:copy";
export const OFFSCREEN_REQUEST = "luvpame:offscreen-copy";
export type CopyKind = "url" | "body";
export type CopyResult = { ok: true } | { ok: false; error: string };
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
export const isCopyRequest = (
  value: unknown,
): value is { type: typeof COPY_REQUEST; kind: CopyKind; tabId: number } =>
  isRecord(value) &&
  value.type === COPY_REQUEST &&
  (value.kind === "url" || value.kind === "body") &&
  Number.isInteger(value.tabId) &&
  Number(value.tabId) >= 0;
export type OffscreenRequest = {
  type: typeof OFFSCREEN_REQUEST;
  requestId: string;
  mode: "text" | "html";
  text: string;
  url: string;
};
export const isOffscreenRequest = (value: unknown): value is OffscreenRequest =>
  isRecord(value) &&
  value.type === OFFSCREEN_REQUEST &&
  typeof value.requestId === "string" &&
  (value.mode === "text" || value.mode === "html") &&
  typeof value.text === "string" &&
  typeof value.url === "string";
export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
