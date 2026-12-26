// A Creation someone shared as a template, read by its share code without a Rokku account.
import {existsSync, mkdirSync, readdirSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {promisify} from "node:util";
import {gunzip} from "node:zlib";
import {apiBase, envelope, fail, print, routePath, timed, transferTimeout, usage} from "./core.mjs";
import {readTar, safePath} from "./source.mjs";

const PART = "[2-9A-HJKMNP-Z]{4}";
const SHARE = new RegExp(`^(?:https?://[^\\s/]+/s/)?RK-?(${PART})-?(${PART})-?(${PART})/?(?:[?#]\\S*)?$`, "i");
// The packer's own caps are far below this; it only stops a download that never ends.
const MAX_BYTES = 128 * 1_048_576;
const GONE = "This share is no longer available. Ask the person who shared it for a new link.";

// The share code a code or share link names, or null for anything else (a creation's title or id).
export function shareCode(ref) {
  const match = SHARE.exec(ref?.trim() ?? "");
  return match && `RK-${match.slice(1).join("-")}`.toUpperCase();
}

// Writes the template's source into dir and what Rokku says about it to .rokku/template.md. Runs nothing.
// No token is sent: the answer is the same for everyone.
export async function pullTemplate(config, code, [, dir], flags) {
  if (!dir) usage("Usage: rokku pull <share code or link> <directory> [--force]");
  if (flags.version !== undefined) usage("A shared template has one version; leave out --version");
  if (existsSync(dir) && readdirSync(dir).length && !flags.force)
    fail(`${dir} is not empty. Pull into a new directory, or pass --force to write over files of the same name`);
  const read = async (route, timeout) => {
    const {path} = routePath(config, route, {code});
    return timed(apiBase(config) + path, {}, timeout);
  };
  const view = await envelope(await read("GET /v1/public/template-shares/{code}"), "pull");
  if (!view.valid) fail(GONE);
  if (!view.template) fail(`This template can only be built in the Rokku app. Open ${view.share_url ?? `https://rokku.ai/s/${code}`} on an iPhone.`);
  const response = await read("GET /v1/public/template-shares/{code}/source.tar.gz", transferTimeout(MAX_BYTES));
  // Taken back between the two reads.
  if (response.status === 404) fail(GONE);
  if (!response.ok) await envelope(response, "pull");
  const tar = await promisify(gunzip)(Buffer.from(await response.arrayBuffer()), {maxOutputLength: MAX_BYTES});
  const files = new Map();
  for (const [path, data] of readTar(tar)) {
    const [, top, ...rest] = path.split("/");
    files.set(top === "source" ? rest.join("/") : ".rokku/template.md", data);
  }
  // Every path is checked before the first file is written.
  const targets = [...files].map(([path, data]) => [safePath(dir, path), data]);
  for (const [target, data] of targets) {
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, data);
  }
  print(`Downloaded the template "${view.title}" into ${dir}. Read ${join(dir, ".rokku/template.md")} first.`);
}
