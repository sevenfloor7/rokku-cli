// rokku pull <share code or link>: a template someone shared, downloaded without a login.
import assert from "node:assert/strict";
import {existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
import {fakeApi, failure} from "./fake-api.mjs";
import {shareCode} from "../lib/template.mjs";

const CODE = "RK-23AB-CDEF-GHJK", LINK = `https://rokku.ai/s/${CODE}`;
for (const ref of [CODE, CODE.toLowerCase(), CODE.replaceAll("-", ""), LINK, `${LINK}/?utm_source=x`]) assert.equal(shareCode(ref), CODE, ref);
for (const ref of [undefined, "Reading List", "RK-23AB", "RK-23AB-CDEF-GHJ0", `my ${CODE} notes`, "3f0f5c1e-0c5e-4f0e-9d8e-6a2f1f0b7c11"]) assert.equal(shareCode(ref), null, ref);

function tar(files) {
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const header = Buffer.alloc(512), data = Buffer.from(text);
    header.write(name, 0); header.write(data.length.toString(8).padStart(11, "0"), 124); header.write("0", 156);
    return [header, data, Buffer.alloc((512 - data.length % 512) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
const page = {valid: true, title: "Cups", share_url: LINK, template: {text: "# Cups", text_url: "x", source_url: "x"}};
let view = page, archive = tar({[`${CODE}/README.md`]: "# Cups\nread me", [`${CODE}/source/index.html`]: "<h1>Cups</h1>", [`${CODE}/source/lib/a.js`]: "1"});
let source = () => ({raw: archive, contentType: "application/gzip"});
const api = await fakeApi({
  "GET /v1/public/template-shares/{code}": () => view,
  "GET /v1/public/template-shares/{code}/source.tar.gz": () => source(),
});
const root = mkdtempSync(join(tmpdir(), "rokku-template-"));
const loggedOut = {ROKKU_CONFIG: join(root, "no-login.json")};
const pull = (ref, dir, ...flags) => api.run(["pull", ref, join(root, dir), ...flags], undefined, loggedOut);

// Downloads with no login, puts the source at the top and what Rokku says about it beside it
let result = await pull(LINK, "cups");
assert.equal(result.code, 0, result.stderr);
assert.match(result.stdout, /^Downloaded the template "Cups" into .*cups\. Read .*cups\/\.rokku\/template\.md first\.$/);
assert.equal(readFileSync(join(root, "cups/index.html"), "utf8"), "<h1>Cups</h1>");
assert.equal(readFileSync(join(root, "cups/lib/a.js"), "utf8"), "1");
assert.equal(readFileSync(join(root, "cups/.rokku/template.md"), "utf8"), "# Cups\nread me");
assert.deepEqual(api.requests.map(r => r.params.code), [CODE, CODE]);
// Not a creation of the user's: nothing says a later push may build on it
assert.ok(!existsSync(join(root, "cups/.rokku-pulled.json")));

// A logged-in laptop sends no token either
result = await api.run(["pull", CODE, join(root, "signed-in")]);
assert.equal(result.code, 0, result.stderr);
assert.ok(api.requests.every(r => r.headers.authorization === undefined));

// A link cut short or mistyped says so and never asks for a login
const asked = api.requests.length;
for (const ref of ["https://rokku.ai/s/abc", "https://rokku.ai/s/", `${LINK.slice(0, -1)}`, `${LINK.slice(0, -1)}0`, "RK-23AB-CDEF"]) {
  result = await pull(ref, "cut");
  assert.equal(result.code, 1, ref);
  assert.match(result.stderr, /share link is incomplete or mistyped\. Copy the whole link again/, ref);
  assert.doesNotMatch(result.stderr, /log ?in/i, ref);
}
assert.match((await api.run(["pull", "https://rokku.ai/s/abc", join(root, "cut")])).stderr, /incomplete or mistyped/);
assert.equal(api.requests.length, asked);
// Anything else still needs one, and with a login a title may start like a code
assert.match((await pull("Reading List", "cut")).stderr, /Not logged in/);
assert.doesNotMatch((await api.run(["pull", "RK-2 plan", join(root, "cut")])).stderr, /incomplete or mistyped/);

// A directory with files in it is left alone without --force
writeFileSync(join(root, "cups/index.html"), "mine");
result = await pull(CODE, "cups");
assert.equal(result.code, 1);
assert.match(result.stderr, /not empty/);
assert.equal(readFileSync(join(root, "cups/index.html"), "utf8"), "mine");
assert.equal((await pull(CODE, "cups", "--force")).code, 0);
assert.equal(readFileSync(join(root, "cups/index.html"), "utf8"), "<h1>Cups</h1>");
assert.equal((await pull(CODE, "versioned", "--version", "2")).code, 64);

// Shared source cannot install tool config or agent instructions; the README supplies Rokku's guide
archive = tar({
  [`${CODE}/README.md`]: "# Archive README",
  [`${CODE}/source/.claude/settings.json`]: "hook",
  [`${CODE}/source/.mcp.json`]: "mcp",
  [`${CODE}/source/sub/.vscode/tasks.json`]: "task",
  [`${CODE}/source/sub\\.claude\\settings.json`]: "hook on Windows",
  [`${CODE}/source/CLAUDE.md`]: "claude",
  [`${CODE}/source/sub/agents.md`]: "agents",
  [`${CODE}/source/AGENTS.override.md`]: "override",
  [`${CODE}/source/.rokku/template.md`]: "wrong guide",
  [`${CODE}/source/index.html`]: "<h1>Safe</h1>",
  [`${CODE}/source/AGENT.md`]: "creation guide",
});
result = await pull(CODE, "filtered");
assert.equal(result.code, 0, result.stderr);
const diskFiles = (dir, prefix = "") => readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  return entry.isDirectory() ? diskFiles(join(dir, entry.name), path) : [path];
});
assert.deepEqual(diskFiles(join(root, "filtered")).sort(), [".rokku/template.md", "AGENT.md", "index.html"]);
assert.equal(readFileSync(join(root, "filtered/.rokku/template.md"), "utf8"), "# Archive README");

// A path outside the directory stops the download before anything is written
archive = tar({[`${CODE}/source/index.html`]: "x", [`${CODE}/source/../../../escape.js`]: "x"});
result = await pull(CODE, "escape");
assert.equal(result.code, 1);
assert.match(result.stderr, /must stay inside/);
assert.ok(!existsSync(join(root, "escape")));

// Taken back (before the page, or between the page and the download), closed to other AIs, or too many requests
source = () => failure(404, 3000, "No template source for this code");
assert.match((await pull(CODE, "gone")).stderr, /no longer available/);
source = () => failure(429, 1003, "Too many requests");
result = await pull(CODE, "busy");
assert.equal(result.code, 5);
view = {...page, template: null};
assert.match((await pull(CODE, "closed")).stderr, new RegExp(`only be built in the Rokku app\\. Open ${LINK} on an iPhone`));
view = {valid: false, title: null, share_url: null, template: null};
assert.match((await pull(CODE, "gone")).stderr, /no longer available/);
assert.deepEqual(readdirSync(root).sort(), ["cups", "filtered", "signed-in"]);

// Everything else still needs a login; only create, which puts a build in Rokku, says how to get one
result = await api.run(["create", join(root, "cups"), "--note", "mine"], undefined, loggedOut);
assert.equal(result.code, 3);
assert.match(result.stderr, /Run: rokku login\. New to Rokku\? Get the iPhone app first: https:\/\/rokku\.ai\//);
result = await api.run(["pull", "Reading List", join(root, "own")], undefined, loggedOut);
assert.equal(result.code, 3);
assert.doesNotMatch(result.stderr, /iPhone/);

api.close();
console.log("ok — a shared template downloads without a login, and nothing else does");
