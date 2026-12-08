import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = resolve(process.env.BENCH_DIRECTORY ?? "/tmp/luvpame-translation-benchmark");
const option = (name: string) => {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  assert(
    process.argv[index + 1] && !process.argv[index + 1]!.startsWith("--"),
    `${name} requires a value`,
  );
  return process.argv[index + 1];
};
const runs = Number(option("--runs") ?? "5");
assert(Number.isInteger(runs) && runs > 0, "--runs must be a positive integer");
const sessionPrefix = option("--session-prefix") ?? `luvbench-${process.pid}`;
const passthrough = ["--model", "--model-file", "--candidate-model-file", "--baseline"].flatMap(
  (name) => {
    const value = option(name);
    return value ? [name, value] : [];
  },
);
const sharedProfile = option("--profile");
const profiles = {
  baseline: option("--baseline-profile") ?? sharedProfile,
  current: option("--current-profile") ?? sharedProfile,
};
const chromeExecutable = option("--chrome") ?? process.env.BENCH_CHROME;
const origin = "http://127.0.0.1:8817";
const bench = join(root, "scripts/bench-browser-translation.ts");

const run = (command: string, args: string[], input?: string) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    input,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10 * 60 * 1000,
  });

const waitForCdp = async (port: number, child: ChildProcess) => {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (child.exitCode !== null)
      throw new Error(`Benchmark browser exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Benchmark browser did not open its CDP port");
};

const waitForServer = async (child: ChildProcess) => {
  let output = "";
  child.stdout?.on("data", (chunk) => (output += chunk));
  child.stderr?.on("data", (chunk) => (output += chunk));
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (child.exitCode !== null) throw new Error(`Benchmark server exited\n${output}`);
    try {
      const response = await fetch(origin);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Benchmark server did not start\n${output}`);
};

const agent = (session: string, args: string[], input?: string) => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const raw = run("agent-browser", ["--session", session, ...args, "--json"], input);
      const parsed = JSON.parse(raw);
      if (!parsed.success) throw new Error(parsed.error ?? `agent-browser failed: ${raw}`);
      return parsed.data;
    } catch (error) {
      lastError = error;
      if (!String(error).includes("outcome_unknown")) throw error;
    }
  }
  throw lastError;
};

const close = (session: string) => {
  try {
    run("agent-browser", ["--session", session, "close"]);
  } catch {}
};

const measurementScript = `(async () => {
  const r = await window.bench.run();
  return {
    elapsedMs: r.elapsedMs,
    firstDomMs: r.firstDomMs,
    firstParagraphMs: r.firstParagraphMs,
    viewportDoneMs: r.viewportDoneMs,
    preparationMs: r.preparationMs,
    requests: r.requests.length,
    completions: r.completions.length,
    expectedRequests: r.expectedRequests,
    logicalCount: r.logicalCount,
    errors: r.errors.length,
    device: r.device,
    modelSha256: r.modelSha256,
    sourceSha256: r.sourceSha256,
  };
})()`;

type Measurement = {
  elapsedMs: number;
  firstDomMs: number;
  firstParagraphMs: number;
  viewportDoneMs: number;
  preparationMs: number;
  requests: number;
  completions: number;
  expectedRequests: number;
  logicalCount: number;
  errors: number;
  device: string;
  modelSha256: string;
  sourceSha256: string;
};
type Row = Measurement & { iteration: number; variant: "baseline" | "current" };

run("bun", [bench, "build", ...passthrough]);
const server = spawn("bun", [bench, "serve", ...passthrough], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
});
const sessions: string[] = [];
const browsers: ChildProcess[] = [];
const rows: Row[] = [];
try {
  await waitForServer(server);
  for (const variant of ["baseline", "current"] as const) {
    const session = `${sessionPrefix}-${variant}`;
    sessions.push(session);
    close(session);
    const extension = join(outputRoot, variant);
    if (chromeExecutable) {
      const profile = profiles[variant];
      assert(profile, "--chrome requires --profile, --baseline-profile, or --current-profile");
      const port = 19333 + (process.pid % 1000) * 2 + (variant === "current" ? 1 : 0);
      const browser = spawn(
        chromeExecutable,
        [
          `--remote-debugging-port=${port}`,
          `--user-data-dir=${profile}`,
          "--no-first-run",
          "--no-default-browser-check",
          "--enable-unsafe-webgpu",
          `--load-extension=${extension}`,
          `--disable-extensions-except=${extension}`,
          `${origin}/?variant=${variant}`,
        ],
        { stdio: "ignore" },
      );
      browsers.push(browser);
      await waitForCdp(port, browser);
      agent(session, ["connect", String(port)]);
    } else {
      agent(session, [
        "--webgpu",
        ...(profiles[variant] ? ["--profile", profiles[variant]!] : []),
        "--extension",
        extension,
        "open",
        `${origin}/?variant=${variant}`,
      ]);
    }
  }
  for (let iteration = 0; iteration < runs; iteration++) {
    const order: ("baseline" | "current")[] =
      iteration % 2 === 0 ? ["baseline", "current"] : ["current", "baseline"];
    for (const variant of order) {
      const session = `${sessionPrefix}-${variant}`;
      const data = agent(session, ["eval", "--stdin"], measurementScript);
      const result = data.result as Measurement;
      assert.equal(result.errors, 0, `${variant} reported native completion errors`);
      assert(
        result.device === "gpu" || result.device === "chrome",
        `${variant} did not use the GPU or Chromium native translation`,
      );
      assert.equal(result.logicalCount, result.expectedRequests, `${variant} skipped work`);
      assert(
        result.device === "chrome" || result.completions >= result.requests,
        `${variant} reused cached inference`,
      );
      rows.push({ iteration, variant, ...result });
      console.log(
        `${iteration + 1}/${runs} ${variant}: elapsed=${result.elapsedMs.toFixed(1)}ms first=${result.firstDomMs.toFixed(1)}ms work=${result.logicalCount}/${result.expectedRequests} errors=${result.errors}`,
      );
    }
  }
} finally {
  for (const session of sessions) close(session);
  for (const browser of browsers) browser.kill();
  server.kill();
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const summarize = (variant: "baseline" | "current") => {
  const values = rows.filter((row) => row.variant === variant).map((row) => row.elapsedMs);
  return {
    runs: values.length,
    medianElapsedMs: median(values),
    minElapsedMs: Math.min(...values),
    maxElapsedMs: Math.max(...values),
    medianFirstDomMs: median(
      rows.filter((row) => row.variant === variant).map((row) => row.firstDomMs),
    ),
  };
};
const summary = {
  runs,
  baseline: summarize("baseline"),
  current: summarize("current"),
  speedup: 0,
  rows,
};
summary.speedup = summary.baseline.medianElapsedMs / summary.current.medianElapsedMs;
mkdirSync(join(outputRoot, "results"), { recursive: true });
const path = join(outputRoot, "results", `summary-${Date.now()}.json`);
writeFileSync(path, JSON.stringify(summary, null, 2));
console.log(
  `median elapsed: baseline=${summary.baseline.medianElapsedMs.toFixed(1)}ms current=${summary.current.medianElapsedMs.toFixed(1)}ms speedup=${summary.speedup.toFixed(2)}x`,
);
console.log(
  `range: baseline=${summary.baseline.minElapsedMs.toFixed(1)}..${summary.baseline.maxElapsedMs.toFixed(1)}ms current=${summary.current.minElapsedMs.toFixed(1)}..${summary.current.maxElapsedMs.toFixed(1)}ms`,
);
console.log(`summary: ${path}`);
