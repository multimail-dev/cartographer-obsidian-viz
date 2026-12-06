import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { networkInterfaces, tmpdir } from "os";
import { join } from "path";

const APP_ROOT = join(import.meta.dir, "..");
const PORT = 43000 + Math.floor(Math.random() * 1000);

let vault: string;
let server: Subprocess;

async function waitForReady(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await Bun.sleep(100);
  }
  throw new Error(`server did not become ready at ${url}`);
}

beforeAll(async () => {
  vault = await mkdtemp(join(tmpdir(), "atlas-transport-"));
  await writeFile(join(vault, "a.md"), "# A\n\nLinks to [[b]].\n");
  await writeFile(join(vault, "b.md"), "# B\n");
  server = Bun.spawn(["bun", join(APP_ROOT, "serve.ts"), vault], {
    env: { ...process.env, PORT: String(PORT) },
    stdout: "ignore",
    stderr: "ignore",
  });
  await waitForReady(`http://127.0.0.1:${PORT}/api/graph`);
});

afterAll(async () => {
  server?.kill();
  await server?.exited;
  await rm(vault, { recursive: true, force: true });
});

test("serve.ts binds Bun.serve to 127.0.0.1 explicitly", async () => {
  const source = await readFile(join(APP_ROOT, "serve.ts"), "utf8");
  expect(source).toContain('const HOSTNAME = "127.0.0.1";');
  expect(source).toMatch(/Bun\.serve\(\{\s*hostname: HOSTNAME,/);
});

test("server answers on loopback", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/graph`);
  expect(res.status).toBe(200);
});

test("server is unreachable on non-loopback IPv4 interfaces", async () => {
  const lanAddrs = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i!.address);
  for (const addr of lanAddrs) {
    let reached = false;
    try {
      await fetch(`http://${addr}:${PORT}/api/graph`, { signal: AbortSignal.timeout(2_000) });
      reached = true;
    } catch {
      // connection refused / timed out: expected
    }
    expect({ addr, reached }).toEqual({ addr, reached: false });
  }
});

test("index.html loads no third-party font CDN", async () => {
  const html = await readFile(join(APP_ROOT, "src", "frontend", "index.html"), "utf8");
  expect(html).not.toContain("fonts.googleapis.com");
  expect(html).not.toContain("fonts.gstatic.com");
  expect(html).not.toMatch(/<(link|script)[^>]+(href|src)="https?:\/\//);
});
