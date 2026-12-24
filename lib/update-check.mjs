// Once a day, says on stderr when a newer rokku-cli is published, so an agent on an old version learns
// of new commands. Skipped against a local API (tests), with ROKKU_UPDATE_CHECK=0, or when npm is slow.
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {CONFIG, apiBase, timed} from "./core.mjs";

export const UPDATE_CHECK = {registry: "https://registry.npmjs.org/rokku-cli/latest", everyMs: 86_400_000, timeoutMs: 2000};

const newer = (a, b) => {
  const [x, y] = [a, b].map(version => String(version).split(/[.-]/).slice(0, 3).map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

export async function updateNote(config, version, now = Date.now()) {
  if (process.env.ROKKU_UPDATE_CHECK === "0" || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(apiBase(config) + "/")) return;
  const path = join(dirname(CONFIG), "update-check.json");
  let state = {};
  try { if (existsSync(path)) state = JSON.parse(readFileSync(path, "utf8")); } catch { state = {}; }
  if (typeof state.checked_at !== "number" || now - state.checked_at >= UPDATE_CHECK.everyMs) {
    try {
      const response = await timed(UPDATE_CHECK.registry, {}, UPDATE_CHECK.timeoutMs);
      if (response.ok) state = {checked_at: now, latest: (await response.json()).version};
    } catch { return; }
    try { mkdirSync(dirname(path), {recursive: true, mode: 0o700}); writeFileSync(path, JSON.stringify(state)); } catch { /* best effort */ }
  }
  if (state.latest && newer(state.latest, version))
    process.stderr.write(`rokku: ${state.latest} is out (this is ${version}); update with: npm install -g rokku-cli\n`);
}
