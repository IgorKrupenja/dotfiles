#!/usr/bin/env bun
/**
 * Back up the cookies of this account's playwright-cli browser, the one Claude chats and skills
 * share, to iCloud Drive, and add them back when Chrome loses them. On 2026-12-02 the first start
 * after a Chrome update dropped every cookie of the `personal` browser (its history and local
 * storage stayed), which signed it out of every site.
 *
 *     bun ~/Projects/dotfiles/claude/browser-state.ts save     # scripts/backup.sh runs it daily
 *     bun ~/Projects/dotfiles/claude/browser-state.ts restore  # adds back the cookies it lacks
 *
 * `save` compares the browser with the newest backup first: when it holds under half the lasting
 * cookies the backup had, it adds the missing ones back, as `restore` does, and says so in a
 * notification. A backup holds the cookies decrypted, in playwright-cli's storage state format, so
 * it still loads whatever Chrome does to its own encrypted cookie store. The 20 newest are kept.
 * Both commands use the browser if it is open, and otherwise start it headless and close it after.
 */
import { chmod, mkdir } from "node:fs/promises";

type Cookie = { name: string; domain: string; path: string; expires: number };

const HOME = Bun.env.HOME ?? "";
/** The account's browser: launchd doesn't set PLAYWRIGHT_CLI_SESSION, and only fun runs this. */
const SESSION = Bun.env.PLAYWRIGHT_CLI_SESSION || "personal";
/** Next to the fun account's private data zips from scripts/backup.sh. The variable is for tests. */
const DIR =
  Bun.env.BROWSER_STATE_DIR || `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/Stuff/Personal/Backups/fun/Browser`;
const KEEP = 20;
/** The config CLAUDE.md starts the browser with. */
const CONFIG = `${import.meta.dir}/playwright-cli.json`;
/** The global playwright-cli. It is run with this Bun, as its shebang wants Node, which launchd's PATH lacks. */
const CLI = Bun.which("playwright-cli", { PATH: `${HOME}/.bun/bin:${Bun.env.PATH ?? ""}` });
/** Where playwright-cli runs: a folder with no `.playwright` above it, which would re-key the browser. */
const CWD = Bun.env.TMPDIR || "/tmp";

async function cli(args: string[]): Promise<string> {
  if (!CLI) throw new Error("playwright-cli isn't installed: bun add -g @playwright/cli");
  const proc = Bun.spawn([process.execPath, CLI, `-s=${SESSION}`, ...args], { cwd: CWD, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code) throw new Error(`playwright-cli ${args.find((a) => !a.startsWith("-"))} failed: ${(err || out).trim()}`);
  return out;
}

/** Runs fn with the browser open: as it is, or started headless for fn and closed after. */
async function withBrowser<T>(fn: () => Promise<T>): Promise<T> {
  const { browsers } = JSON.parse(await cli(["list", "--json"])) as { browsers: { name: string; status: string }[] };
  if (browsers.some((b) => b.name === SESSION && b.status === "open")) return fn();
  await cli(["open", "about:blank", "--persistent", `--config=${CONFIG}`]);
  try {
    return await fn();
  } finally {
    await cli(["close"]);
  }
}

async function cookies(): Promise<Cookie[]> {
  return JSON.parse(await cli(["--raw", "run-code", "async page => await page.context().cookies()"]));
}

/** Cookies that outlive a browser restart (a session cookie's expires is -1) and haven't expired. */
const lasting = (list: Cookie[]) => list.filter((c) => c.expires > Date.now() / 1000);
const key = (c: Cookie) => `${c.name}\t${c.domain}\t${c.path}`;

/** Adds the lasting cookies of backup file `file` that the browser lacks, and returns how many. */
async function addMissing(file: string): Promise<number> {
  const backup: { cookies: Cookie[] } = await Bun.file(file).json();
  const have = new Set((await cookies()).map(key));
  const missing = lasting(backup.cookies).filter((c) => !have.has(key(c)));
  if (missing.length) await cli(["run-code", `async page => { await page.context().addCookies(${JSON.stringify(missing)}); }`]);
  return missing.length;
}

/** The backups, oldest first: they are named by the time they were made. */
async function backups(): Promise<string[]> {
  try {
    return (await Array.fromAsync(new Bun.Glob(`${SESSION}-*.json`).scan(DIR))).sort().map((f) => `${DIR}/${f}`);
  } catch {
    return []; // no folder yet
  }
}

function notify(message: string): void {
  console.log(message);
  Bun.spawnSync(["osascript", "-e", `display notification ${JSON.stringify(message)} with title "Browser cookies"`]);
}

async function save(): Promise<void> {
  const all = await backups();
  const newest = all.at(-1);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const jar = await withBrowser(async () => {
    if (newest) {
      const had = lasting((await Bun.file(newest).json()).cookies).length;
      const has = lasting(await cookies()).length;
      if (had >= 10 && has < had / 2) {
        const added = await addMissing(newest);
        notify(`${SESSION} had ${has} of ${had} cookies left. Added ${added} back from the backup of ${newest.match(/\d{4}-\d{2}-\d{2}/)?.[0]}.`);
      }
    }
    return cookies();
  });
  const file = `${DIR}/${SESSION}-${stamp}.json`;
  await mkdir(DIR, { recursive: true });
  await Bun.write(file, JSON.stringify({ cookies: jar, origins: [] }));
  await chmod(file, 0o600);
  for (const old of [...all, file].slice(0, -KEEP)) await Bun.file(old).delete();
  console.log(`Saved ${jar.length} cookies to ${file}`);
}

async function restore(): Promise<void> {
  const newest = (await backups()).at(-1);
  if (!newest) throw new Error(`No backup in ${DIR}`);
  const added = await withBrowser(() => addMissing(newest));
  console.log(`Added ${added} missing cookies from ${newest}`);
}

const command = Bun.argv[2];
if (command === "save") await save();
else if (command === "restore") await restore();
else {
  console.error("usage: browser-state.ts save | restore");
  process.exit(2);
}
