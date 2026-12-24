import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "murmur-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the command line, stopped after ten seconds whatever it does. */
function run(...args: string[]) {
  return Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), ...args], {
    cwd: dir,
    timeout: 10_000,
  });
}

test("--max-chunk refuses what it cannot cut by, instead of never ending", () => {
  writeFileSync(join(dir, "page.txt"), "Open from Tuesday to Saturday.");
  for (const size of ["0", "-5", "ten"]) {
    const { exitCode, stderr } = run("index", "page.txt", `--max-chunk=${size}`);
    expect(exitCode).toBe(1);
    expect(stderr.toString()).toContain("--max-chunk");
  }
  expect(existsSync(join(dir, "murmur-index.json"))).toBe(false);
  expect(run("index", "page.txt", "--max-chunk=12").exitCode).toBe(0);
}, 45_000);

test("without a file, a folder or a URL it fails, so that a build notices", () => {
  const { exitCode, stdout } = run("index", "--out=missing.json");
  expect(exitCode).toBe(1);
  expect(stdout.toString()).toContain("murmur index <dir|file|url>");
  expect(existsSync(join(dir, "missing.json"))).toBe(false);
  expect(run("index", "--help").exitCode).toBe(0);
}, 45_000);

test("reads the addresses of a sitemap as XML writes them", async () => {
  const asked: string[] = [];
  const site = Bun.serve({
    port: 0,
    fetch(request) {
      const { origin, pathname, search } = new URL(request.url);
      if (pathname === "/sitemap.xml")
        return new Response(`<urlset><url><loc>${origin}/?id=7&amp;lang=fr</loc></url></urlset>`);
      asked.push(search);
      return new Response("<title>Hours</title><main><p>From Tuesday.</p></main>");
    },
  });
  try {
    // Not `run`: its wait would keep this server from answering.
    const cli = Bun.spawn(
      ["bun", join(import.meta.dir, "../src/cli.ts"), "index", `${site.url}sitemap.xml`],
      { cwd: dir, timeout: 10_000, stdout: "ignore" },
    );
    expect(await cli.exited).toBe(0);
  } finally {
    site.stop(true);
  }
  expect(asked).toEqual(["?id=7&lang=fr"]);
}, 45_000);
