// Creation lifecycle, Home and theme commands send what the routes expect.
import assert from "node:assert/strict";
import {createHash, randomUUID} from "node:crypto";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import {fakeApi, failure} from "./fake-api.mjs";
import {printProblems} from "../lib/source.mjs";

const originalStderrWrite = process.stderr.write;
let problemsOutput = "";
process.stderr.write = text => { problemsOutput += text; return true; };
try {
  printProblems({errors: [{path: "Card.tsx", message: "bad prop"}, {path: "Other.tsx", message: "bad import"}],
    warnings: [{path: "Card.tsx", message: "unused"}]});
  assert.equal(problemsOutput, "error  Card.tsx bad prop\nerror  Other.tsx bad import\n" +
    "Card components and props: run rokku card-guide <dir> and read <dir>/.rokku/card-guide/RN/Components.d.ts\nwarn   Card.tsx unused\n");
  problemsOutput = "";
  printProblems({errors: [{path: "index.html", message: "bad html"}], warnings: [{path: "Card.tsx", message: "unused"}]});
  assert.equal(problemsOutput, "error  index.html bad html\nwarn   Card.tsx unused\n");
  problemsOutput = "";
  printProblems({errors: [{path: "", message: "Card.tsx:3:9 - error TS2339: Property does not exist."}]});
  assert.equal(problemsOutput, "error   Card.tsx:3:9 - error TS2339: Property does not exist.\n" +
    "Card components and props: run rokku card-guide <dir> and read <dir>/.rokku/card-guide/RN/Components.d.ts\n");
  problemsOutput = "";
  printProblems({errors: [{path: "index.html", message: "Card.tsx:3:9 - error TS2339: Property does not exist."},
    {path: "", message: "Error in Card.tsx:3:9"}, {path: "", message: "index.ts:3:9 - error TS2339: Property does not exist."}]});
  assert.doesNotMatch(problemsOutput, /Card components and props/);
} finally {
  process.stderr.write = originalStderrWrite;
}

const PING = {artifact_id: randomUUID(), title: "Ping", latest_version: 3, lifecycle_revision: 4, lifecycle_state: "active", app_url: null};
const OLD = {artifact_id: randomUUID(), title: "Old", latest_version: 1, lifecycle_revision: 2, lifecycle_state: "trashed", can_restore: true};
let home = {revision: 7, items: [
  {artifact_id: PING.artifact_id, title: "Ping", home_size: "m", artifact_version: 3, home_order: "grid-v1-00000005"},
  {artifact_id: randomUUID(), title: "Notes", home_size: "s", artifact_version: 1, home_order: "grid-v1-00000001"}]};
let tokens = {revision: 11, system_version: 2, theme: {kind: "saved", name: "Calm", version: 3}, updated_at: "2026-11-17T08:00:00Z"};
const themes = [{theme_id: randomUUID(), name: "Calm", created_at: "2026-11-01T00:00:00Z"}, {theme_id: randomUUID(), name: "Bright", created_at: "2026-11-02T00:00:00Z"}];
tokens.theme.id = themes[0].theme_id;
const valuesResult = {revision: 11, digest: "digest", recent_versions: [10], theme: tokens.theme,
  value_kinds: {hex: {type: "string"}, Character: {type: "object"}},
  values: {hex: {accent: "#123456"}, Character: {motion: "static"}, Background: {mode: "solid"}},
  edited: [], semantic_colors: {}, theme_assets: [], capabilities: {}};
let homeRefusal = null, homeMutate = false, checkErrors = [], runtime = null;

const facts = {revision: 11, system_version: 2, value_kinds_version: "vk-1", generation_bundle_digest: "bundle", text: "# Theme\nUse these tokens.\n"};
let guide = {generation_bundle_digest: "bundle", files: [
  {path: "RN/Components.d.ts", text: "declare namespace Rokku {}"},
  {path: "extra.md", text: "More guidance"},
  {path: "CardDesign.md", text: "Design a card"},
  {path: "RN/GenerationGuide.md", text: "Card contract"},
]};
let artifactGuide = {files: [{path: "guide/start.md", text: "Start"}, {path: "example/index.html", text: "Example"}, {path: "platform/records-worker.mjs", text: "Worker"}]};
let factsResult = facts, checkRender, renderViews = [], shotFailure = false, themeConflict = false;
const themeResult = {revision: 12, system_version: 2, value_kinds_version: "vk-1",
  readability_adjustments: [{key: "semantic/color/text", from: "#eee", to: "#111"}],
  readability_warnings: [{appearance: "light", foreground: "text", background: "surface", foreground_value: "#eee", background_value: "#fff"}],
  unchanged_keys: ["semantic/color/accent"], normalized: null};
const themeAssets = [{label: "mark", kind: "drawing", width: 8, height: 9, used_by: ["semantic/image/logo"], id: "asset-1"}];
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const shot = {surface: "page_first", width: 1, height: 1, sha256: createHash("sha256").update(png).digest("hex")};
const CHECK_NEW = "POST /v1/agents/{agent_id}/artifacts:check";
const CHECK_EXISTING = "POST /v1/agents/{agent_id}/artifacts/{artifact_id}/versions:check";
const RENDER = "GET /v1/agents/{agent_id}/artifact-check-renders/{render_id}";
const SHOT = "GET /v1/agents/{agent_id}/artifact-check-renders/{render_id}/shots/{surface}";
let uploaded = Buffer.alloc(0);
const upload = createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  uploaded = Buffer.concat(parts);
  response.writeHead(200).end();
});
await new Promise(done => upload.listen(0, "127.0.0.1", done));
const attachmentId = randomUUID();
let generationPolls = 0, generationOutcome = "succeeded";
const generationReply = () => ++generationPolls < 2 ? {id: "gen-1", state: "running", failure: null, asset: null}
  : generationOutcome === "succeeded" ? {id: "gen-1", state: "succeeded", failure: null, asset: themeAssets[0]}
  : {id: "gen-1", state: "failed", failure: "credit_exhausted", asset: null};
let themeShare = {code: "K7Q2MX", name: "Calm", state: "ready", share_url: "https://rokku.test/t/K7Q2MX", price_credits: 0, includes_images: false, omits_images: true}, shareAdds = 0;
const api = await fakeApi({
  "GET /v1/home-card-guide": () => guide,
  "GET /v1/artifact-guide": () => artifactGuide,
  "GET /v1/design-tokens/current/facts": () => factsResult,
  "GET /v1/design-tokens/current/values": () => valuesResult,
  "POST /v1/design-tokens/current/apply": () => themeConflict
    ? {status: themeConflict === "body" ? 200 : 409, body: {code: 3001, data: null, error: {message: "Conflict", details: {reason: "version_conflict", revision: 13, system_version: 2, value_kinds_version: "vk2"}}}}
    : themeResult,
  "POST /v1/design-tokens/current/generate": () => themeResult,
  "GET /v1/theme-assets": () => themeAssets,
  "POST /v1/theme-assets": () => themeAssets[0],
  "POST /v1/theme-assets:generate": () => ({id: "gen-1", state: "queued", failure: null, asset: null}),
  "GET /v1/theme-assets/generations/{generation_id}": request => generationReply(request),
  "DELETE /v1/theme-assets/{asset_id}": () => ({noContent: true}),
  "POST /v1/agents/{agent_id}/attachments": r => ({attachment: {attachment_id: attachmentId, state: "uploading"}, upload_session: {
    state: "available", grants: [{part_number: 1, offset_bytes: 0, size_bytes: r.body.size_bytes, method: "PUT",
      url: `http://127.0.0.1:${upload.address().port}/part`, headers: [{name: "content-length", value: `${r.body.size_bytes}`}]}], next_cursor: null}}),
  "POST /v1/agents/{agent_id}/attachments/{attachment_id}/upload-session": () => ({attachment_id: attachmentId, upload_session: {state: "empty"}}),
  "POST /v1/agents/{agent_id}/attachments/{attachment_id}/complete": () => ({attachment_id: attachmentId, accepted: true}),
  "GET /v1/agents/{agent_id}/attachments/{attachment_id}": () => ({attachment_id: attachmentId, state: "ready"}),
  [CHECK_EXISTING]: () => ({errors: checkErrors, warnings: [], render: checkRender}),
  [RENDER]: () => renderViews.length > 1 ? renderViews.shift() : renderViews[0],
  [SHOT]: () => shotFailure === "network" ? {disconnect: true} : shotFailure ? failure(500, 5000, "download failed") : {raw: png, contentType: "image/png"},
  "GET /v1/agents/{agent_id}/artifacts": r => ({items: r.query.lifecycle === "trashed" ? [OLD] : [PING], next_cursor: null}),
  "POST /v1/agents/{agent_id}/artifacts/{artifact_id}/trash": () => ({purge_after: "2026-12-17T00:00:00Z"}),
  "POST /v1/agents/{agent_id}/artifacts/{artifact_id}/restore": () => ({}),
  "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/runtime": () => runtime,
  "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/versions/{version}/deployments/{deployment_id}": () => ({deployment_state: "dispatched"}),
  "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/usage": () => ({month_start: "2026-11-01", dimensions: [{dimension: "requests", owner: 3, public: 0, status: "ok"}]}),
  "GET /v1/home/artifacts": () => home,
  "GET /v1/home/layout": () => ({revision: home.revision, columns: 4, rows: ["A B C ."], items: home.items.map((item, index) => ({
    key: String.fromCharCode(65 + index), artifact_id: item.artifact_id, title: item.title, home_size: item.home_size,
    shared: false, row: 0, column: index}))}),
  "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/versions/{version}": () => ({manifest: {rn_card: {size: "m"}}}),
  "PATCH /v1/home/artifacts/{artifact_id}": r => homeRefusal
    ? {status: 409, body: {code: 3001, data: null, error: {message: "Not on Home", details: {reason: homeRefusal}}}}
    : (homeMutate && (() => {
      const items = home.items.filter(item => item.artifact_id !== r.params.artifact_id);
      const item = home.items.find(item => item.artifact_id === r.params.artifact_id) ?? {artifact_id: r.params.artifact_id, title: PING.title, home_size: "m", artifact_version: 3};
      const target = r.body.home_position;
      const index = target === "top" ? 0 : target === "bottom" ? items.length : target?.artifact_id
        ? items.findIndex(other => other.artifact_id === target.artifact_id) + (target.relation === "after" ? 1 : 0) : items.length;
      items.splice(index, 0, {...item, home_size: r.body.home_size ?? item.home_size});
      home = {...home, items: items.map((entry, i) => ({...entry, home_order: `grid-v1-${String(i + 1).padStart(8, "0")}`}))};
    })(), {revision: r.body.expected_revision + 1, artifact_id: r.params.artifact_id, item: null}),
  "DELETE /v1/home/artifacts/{artifact_id}": r => ({revision: 8, artifact_id: r.params.artifact_id, item: null}),
  "GET /v1/design-tokens/current": () => tokens,
  "GET /v1/design-token-themes": () => ({items: themes, next_cursor: null}),
  "POST /v1/design-token-themes": r => themes.some(theme => theme.name === r.body.name &&
      tokens.theme?.kind === "saved" && tokens.theme.id === theme.theme_id)
    ? {theme_id: randomUUID(), name: r.body.name}
    : themes.some(theme => theme.name === r.body.name)
    ? {status: 409, body: {code: 3001, data: null, error: {message: "resource version conflict", details: {current_version: 11, reason: "version_conflict"}}}}
    : r.body.name === "Taken" ? {status: 409, body: {code: 3001, data: null, error: {message: "name taken", details: {name: "Taken", reason: "name_taken"}}}}
    : r.body.name === "Raced" ? {status: 409, body: {code: 3001, data: null, error: {message: "resource version conflict", details: {current_version: 12, reason: "version_conflict"}}}}
    : {theme_id: randomUUID(), name: r.body.name},
  "POST /v1/design-token-themes/{theme_id}/apply": () => tokens,
  "POST /v1/design-token-themes/{theme_id}/share": r => r.body?.price_credits === 9
    ? {status: 409, body: {code: 3001, data: null, error: {message: "already shared", details: {reason: "theme_already_shared"}}}}
    : {...themeShare, state: "preparing", price_credits: r.body?.price_credits ?? 0, includes_images: Boolean(r.body?.include_images)},
  "GET /v1/design-token-themes/{theme_id}/share": () => themeShare ?? failure(404, 4004, "not shared"),
  "POST /v1/theme-shares/{code}/withdraw": r => ({...themeShare, code: r.params.code, withdrawn_at: "2026-12-25T00:00:00Z"}),
  "GET /v1/theme-shares": () => ({items: [{...themeShare, theme_id: themes[0].theme_id, created_at: "2026-12-24T08:00:00Z", taken_down: false, withdrawn_at: null}], next_cursor: null}),
  "GET /v1/theme-shares/{code}": r => ({name: "Dusk", compatible: r.params.code !== "OLDAPP", price_credits: r.params.code === "PAID" ? 5 : 0, image_count: 0, document: {}}),
  "POST /v1/theme-shares/{code}/add": () => shareAdds++ === 0 ? failure(503, 5000, "images still packing") : {theme_id: randomUUID(), name: "Dusk 2"},
  "POST /v1/design-tokens/current/undo": () => ({...tokens, theme: {kind: "system"}}),
  "POST /v1/design-tokens/current/builtin-themes/{builtin_id}/apply": r => r.params.builtin_id === "dot"
    ? {...tokens, theme: {kind: "builtin", id: "dot", version: 15, name: "dot"}}
    : {status: 200, body: {code: 3000, data: null, error: {message: "Design-token theme source not found", details: {reason: "not_found"}}}},
  "POST /v1/design-tokens/current/reset": () => ({...tokens, theme: {kind: "saved", id: randomUUID(), version: null, is_modified: false}}),
  "DELETE /v1/design-token-themes/{theme_id}": () => null,
  [CHECK_NEW]: () => ({errors: checkErrors, warnings: [], render: checkRender}),
});
const {run, last} = api;
assert.match((await run(["help", "home"])).stdout, /s icon \(shows manifest icon_symbol instead of Card\.tsx\); m card; l wide card/);

// creations
assert.match((await run(["trash", "Ping"])).stdout, /in the trash until 2026-12-17/);
assert.deepEqual(last("POST /v1/agents/{agent_id}/artifacts/{artifact_id}/trash").body, {expected_lifecycle_revision: 4});
assert.match((await run(["untrash", "Old"])).stdout, /Old is back/);
assert.equal(last("POST /v1/agents/{agent_id}/artifacts/{artifact_id}/restore").params.artifact_id, OLD.artifact_id);
OLD.artifact_type = "html_app";
runtime = {deployment_id: randomUUID(), artifact_version: 1, admission_state: "active"};
assert.match((await run(["untrash", "Old"])).stdout, /Old is back; deployment dispatched\./);
runtime = {deployment_id: null, artifact_version: 1, admission_state: "suspended"};
assert.match((await run(["untrash", "Old"])).stdout, /Old is back, but its app is not running yet\. Ask Rokku to start it: rokku ask "…"/);
runtime = failure(503, 5000, "unavailable");
const unchecked = await run(["untrash", "Old"]);
assert.equal(unchecked.stdout, "Old is back.");
assert.match(unchecked.stderr, /\(Could not check whether its app is running: .*unavailable\)/);
OLD.static = true;
const runtimeCount = api.requests.filter(r => r.route.endsWith("/runtime")).length;
assert.equal((await run(["untrash", "Old"])).stdout, "Old is back.");
assert.equal(api.requests.filter(r => r.route.endsWith("/runtime")).length, runtimeCount);
assert.match((await run(["usage", "Ping", "--month", "2026-10"])).stdout, /requests\s+3/);
assert.equal(last("GET /v1/agents/{agent_id}/artifacts/{artifact_id}/usage").query.month, "2026-10-01");

// Home follows the backend layout order and revision.
const listed = (await run(["home"])).stdout.split("\n");
assert.match(listed[1], /^A\s+Ping/); assert.match(listed[2], /^B\s+Notes/);
assert.match((await run(["home", "size", "Ping", "l"])).stdout, /is now l \(wide\) on your Home/);
assert.match((await run(["home", "list"])).stdout, /m \(card\)|l \(wide\)/, "sizes use the App's names");
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body, {expected_revision: 7, home_size: "l"});
// moving asks Rokku to rank the item (home_position), in one PATCH
await run(["home", "move", "Ping", "--top"]);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body, {expected_revision: 7, home_position: "top"});
await run(["home", "move", "Ping", "--bottom"]);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body, {expected_revision: 7, home_position: "bottom"});
// Layout order is Ping, Notes, Loose: place 1 among the others is before Loose.
home = {...home, items: [...home.items, {artifact_id: randomUUID(), title: "Loose", home_size: "s", artifact_version: 1, home_order: null}]};
await run(["home", "move", "Ping", "--slot", "1"]);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body.home_position, {relation: "before", artifact_id: home.items[2].artifact_id});
assert.doesNotMatch((await run(["home"])).stdout, /SLOT|99999999/);
assert.equal((await run(["home", "move", "Ping", "--top", "--bottom"])).code, 64);
await run(["home", "version", "Ping", "2"]);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body, {expected_revision: 7, artifact_version: 2});
// a version that is no longer running comes back through the Agent, which republishes its source
PING.active_version = 3; homeRefusal = "version_not_live";
const stopped = await run(["home", "version", "Ping", "2"]);
assert.equal(stopped.code, 1); assert.match(stopped.stderr, /v2 is not running.*rokku ask "Restore Ping v2"/);
assert.doesNotMatch(stopped.stderr, /restore-version/);
delete PING.active_version; homeRefusal = null;
assert.equal((await run(["home", "size", "Ping", "xl"])).code, 64);
const refused = await run(["home", "remove", "Ping"]);
assert.equal(refused.code, 64); assert.match(refused.stderr, /home add .* puts it back\); pass --yes/); assert.doesNotMatch(refused.stderr, /cannot be undone/);
assert.equal(last("DELETE /v1/home/artifacts/{artifact_id}"), undefined, "nothing removed without --yes");
assert.match((await run(["home", "remove", "Ping", "--yes"])).stdout, /put it back with: rokku home add/);
assert.equal(last("DELETE /v1/home/artifacts/{artifact_id}").query.expected_revision, "7");
// several at once: every name is checked first, so a wrong one removes nothing
const deletesBefore = api.requests.filter(r => r.route === "DELETE /v1/home/artifacts/{artifact_id}").length;
assert.notEqual((await run(["home", "remove", "Ping", "Nope", "--yes"])).code, 0);
assert.equal(api.requests.filter(r => r.route === "DELETE /v1/home/artifacts/{artifact_id}").length, deletesBefore);
assert.match((await run(["home", "remove", "Ping", "Ping", "--yes"])).stdout, /Ping, Ping are off your Home/);
assert.equal(api.requests.filter(r => r.route === "DELETE /v1/home/artifacts/{artifact_id}").length, deletesBefore + 2);
assert.equal((await run(["home", "size", "Ping", "s", "extra"])).code, 64);

// adding to Home is the same PATCH, for a creation not on Home yet
const OTHER = {artifact_id: PING.artifact_id};
home = {...home, items: home.items.filter(i => i.artifact_id !== OTHER.artifact_id)};
assert.match((await run(["home", "add", "Ping", "--size", "s"])).stdout, /Ping v3 is on your Home \(icon\)/);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body, {expected_revision: 7, artifact_version: 3, home_size: "s"});
await run(["home", "add", "Ping", "--version", "2"]);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body, {expected_revision: 7, artifact_version: 2});
assert.equal((await run(["home", "add", "Ping", "--size", "xl"])).code, 64);
PING.active_version = 2;
await run(["home", "add", "Ping"]);
assert.equal(last("PATCH /v1/home/artifacts/{artifact_id}").body.artifact_version, 2, "Home gets the running version, not one still deploying");
homeRefusal = "version_not_live";
const deploying = await run(["home", "add", "Ping", "--version", "3"]);
assert.equal(deploying.code, 1); assert.match(deploying.stderr, /v3 is not live yet.*--version 2/);
delete PING.active_version;
homeRefusal = "home_card_required";
const cardless = await run(["home", "add", "Ping"]);
assert.equal(cardless.code, 1, "a version without a Home card is not a conflict"); assert.match(cardless.stderr, /has no Home card/);
assert.match(cardless.stderr, /rokku card-guide <dir>/);
homeRefusal = null; homeMutate = true;
home = {...home, items: [
  {artifact_id: home.items[0].artifact_id, title: "Notes", home_size: "s", artifact_version: 1, home_order: "grid-v1-00000001"},
  {artifact_id: PING.artifact_id, title: "Ping", home_size: "m", artifact_version: 3, home_order: "grid-v1-00000002"},
  {artifact_id: home.items.at(-1).artifact_id, title: "Loose", home_size: "s", artifact_version: 1, home_order: "grid-v1-00000003"}]};
const before = await run(["home", "move", "Ping", "--before", "Notes"]);
assert.equal(before.code, 0, before.stderr);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body.home_position, "top");
assert.match(before.stdout, /Ping is now at row 1, column 1 of Home\./);
const after = await run(["home", "move", "Ping", "--after", "Loose"]);
assert.equal(after.code, 0, after.stderr);
assert.deepEqual(last("PATCH /v1/home/artifacts/{artifact_id}").body.home_position, "bottom");
assert.match(after.stdout, /Ping is now at row 1, column 3 of Home\./);
const absentNeighbor = await run(["home", "move", "Ping", "--after", "Missing"]);
assert.equal(absentNeighbor.code, 1);
assert.match(absentNeighbor.stderr, /Missing is not on your Home/);
const selfNeighbor = await run(["home", "move", "Ping", "--before", "Ping"]);
assert.equal(selfNeighbor.code, 1);
assert.match(selfNeighbor.stderr, /Pick another Creation to move it next to\./);
const iconSize = await run(["home", "size", "Ping", "s"]);
assert.equal(iconSize.code, 0, iconSize.stderr);
assert.match(iconSize.stdout, /Size s shows only the icon\. Use m or l to show the card\./);
home = {...home, items: home.items.filter(item => item.artifact_id !== PING.artifact_id)};
const iconAdd = await run(["home", "add", "Ping", "--size", "s"]);
assert.equal(iconAdd.code, 0, iconAdd.stderr);
assert.match(iconAdd.stdout, /Size s shows only the icon\. Use m or l to show the card\./);
assert.match(iconAdd.stdout, /Ping is now at row 1, column 3 of Home\./);
homeMutate = false;

// an unknown flag is refused, not ignored
const unknown = await run(["secret", "set", "TOKEN", "--host", "api.example.com", "--value", "abc"]);
assert.equal(unknown.code, 64); assert.match(unknown.stderr, /has no --value/);
assert.equal((await run(["home", "list", "--bogus"])).code, 64);
const trailing = await run(["creations", "--bogus"]);
assert.equal(trailing.code, 64); assert.match(trailing.stderr, /has no --bogus/, "a trailing unknown flag is unknown, not missing a value");

// themes: apply/undo carry the current revisions
assert.match((await run(["theme"])).stdout, /"Calm"/);
const savedList = (await run(["theme", "list"])).stdout;
assert.match(savedList, /IN USE/);
assert.match(savedList, /Calm\s+yes\s+/);
assert.match(savedList, /Bright/);
tokens.theme.is_modified = true;
assert.match((await run(["theme"])).stdout, /"Calm", changed and not saved yet \(from "Calm"\)/);
assert.match((await run(["theme", "list"])).stdout, /Calm\s+yes, changed\s+/);
tokens.theme.is_modified = false;
// an unchanged saved theme is already saved: nothing is sent
const savesBefore = api.requests.filter(r => r.route === "POST /v1/design-token-themes").length;
assert.equal((await run(["theme", "save"])).stdout, '"Calm" is already saved.');
assert.equal((await run(["theme", "save", "Calm"])).stdout, '"Calm" is already saved.');
assert.equal(api.requests.filter(r => r.route === "POST /v1/design-token-themes").length, savesBefore);
tokens.theme = {kind: "saved", id: themes[0].theme_id, version: 3, is_modified: true};
assert.equal((await run(["theme", "save"])).stdout, 'Updated the saved theme "Calm".');
assert.deepEqual(last("POST /v1/design-token-themes").body, {name: "Calm", expected_revision: 11});
// the untouched default theme is not saved under its built-in name
const savedTheme = tokens.theme;
tokens.theme = {kind: "builtin", id: "dot", name: "dot", version: 3, is_modified: false};
assert.equal((await run(["theme", "save"])).code, 64);
tokens.theme = savedTheme;
tokens.theme = {kind: "builtin", id: "dot", is_modified: true};
const unnamedSave = await run(["theme", "save"]);
assert.equal(unnamedSave.code, 64);
assert.match(unnamedSave.stderr, /This theme has no name yet\. Name it: rokku theme save <name>/);
tokens.theme = {kind: "saved", id: themes[0].theme_id, name: "Sea", version: 3, is_modified: true};
assert.equal((await run(["theme", "save"])).stdout, 'Saved the current theme as "Sea".');
assert.deepEqual(last("POST /v1/design-token-themes").body, {name: "Sea", expected_revision: 11});
assert.equal((await run(["theme", "save", "Mine"])).stdout, 'Saved the current theme as "Mine".');
assert.deepEqual(last("POST /v1/design-token-themes").body, {name: "Mine", expected_revision: 11});
// a taken name is explained, whether the server says name_taken or (older servers) version_conflict
const reused = await run(["theme", "save", "Bright"]);
assert.equal(reused.code, 4); assert.match(reused.stderr, /Another saved theme is already called "Bright".*rokku theme delete "Bright"/s);
const taken = await run(["theme", "save", "Taken"]);
assert.equal(taken.code, 4); assert.match(taken.stderr, /Another saved theme is already called "Taken"/);
// a real version conflict is not mistaken for a taken name
const raced = await run(["theme", "save", "Raced"]);
assert.equal(raced.code, 4); assert.doesNotMatch(raced.stderr, /already called/); assert.match(raced.stderr, /version_conflict/);
await run(["theme", "apply", "bright"]);
assert.equal(last("POST /v1/design-token-themes/{theme_id}/apply").params.theme_id, themes[1].theme_id);
assert.deepEqual(last("POST /v1/design-token-themes/{theme_id}/apply").body, {expected_revision: 11, expected_system_version: 2, expected_theme_version: 3});
assert.match((await run(["theme", "undo"])).stdout, /default theme/);
// reset clears edits and keeps the theme; a saved theme deleted while in use is the current look, unsaved
assert.match((await run(["theme", "reset"])).stdout, /^Cleared your edits; your Rokku is still on your current look \(not saved\)\.$/);
// not a saved theme: the built-in default dot, at its newest preset (no version sent)
assert.match((await run(["theme", "apply", "Dot"])).stdout, /^Switched to the default theme, dot\./);
const builtin = last("POST /v1/design-tokens/current/builtin-themes/{builtin_id}/apply");
assert.equal(builtin.params.builtin_id, "dot"); assert.deepEqual(builtin.body, {expected_revision: 11, expected_system_version: 2, expected_theme_version: 3});
const missing = await run(["theme", "apply", "nope"]);
assert.equal(missing.code, 1); assert.match(missing.stderr, /No theme is called "nope". Saved themes: "Calm", "Bright"; the default theme: dot/);
assert.equal((await run(["theme", "delete", "Calm"])).code, 64);
await run(["theme", "delete", "Calm", "--yes"]);
assert.equal(last("DELETE /v1/design-token-themes/{theme_id}").params.theme_id, themes[0].theme_id);
const values = await run(["theme", "values", "Character", "hex"]);
assert.equal(values.code, 0, values.stderr);
assert.deepEqual(JSON.parse(values.stdout), {theme: valuesResult.theme, value_kinds: valuesResult.value_kinds,
  values: {hex: valuesResult.values.hex, Character: valuesResult.values.Character}});
assert.equal(last("GET /v1/design-tokens/current/values").search, "?value_kinds=Character&value_kinds=hex");
valuesResult.unknown_value_kinds = ["missing"];
assert.deepEqual(JSON.parse((await run(["theme", "values", "missing"])).stdout),
  {theme: valuesResult.theme, value_kinds: valuesResult.value_kinds, values: {}, unknown_value_kinds: ["missing"]});
delete valuesResult.unknown_value_kinds;
assert.deepEqual(JSON.parse((await run(["theme", "values", "hex", "--raw"])).stdout), valuesResult);
assert.deepEqual(JSON.parse((await run(["theme", "values"])).stdout), {theme: valuesResult.theme, values: valuesResult.values,
  edited: [], semantic_colors: {}, theme_assets: [], capabilities: {}});
assert.equal(last("GET /v1/design-tokens/current/values").search, "");
const set = await run(["theme", "set", "semantic/color/accent=#FF6600", 'references/x={"kind":"image","image":"asset-1"}', "--reset", "semantic/color/old"]);
assert.equal(set.code, 0, set.stderr);
assert.deepEqual(last("POST /v1/design-tokens/current/apply").body, {expected_revision: 11, expected_system_version: 2,
  expected_value_kinds_version: "vk-1", changes: [{key: "semantic/color/accent", value: "#FF6600"},
    {key: "references/x", value: {kind: "image", image: "asset-1"}}], reset_keys: ["semantic/color/old"]});
await run(["theme", "set", "semantic/color/accent=#FF6600", "--name", "Sea"]);
assert.equal(last("POST /v1/design-tokens/current/apply").body.name, "Sea");
assert.match(set.stdout, /Theme updated \(revision 12\)/);
assert.match(set.stdout, /  Adjusted for readability: semantic\/color\/text from #eee to #111/);
assert.match(set.stdout, /  Still hard to read in light mode: text \(#eee\) on surface \(#fff\)/);
assert.match((await run(["help", "theme"])).stdout, /Rokku's avatar is not part of the theme: to change it, use rokku avatar\.$/);
// a verb's help is just that verb, with the values its flags take
for (const args of [["help", "theme", "image"], ["theme", "image", "--help"], ["theme", "image", "generate", "--help"]]) {
  const help = (await run(args)).stdout;
  assert.match(help, /^rokku theme image \[list \| add <file>/); assert.match(help, /--aspect-ratio 1:1\|3:4\|4:3\|2:3\|3:2\|9:16\|16:9/);
  assert.doesNotMatch(help, /theme set/);
}
assert.match((await run(["theme", "share", "--help"])).stdout, /^rokku theme share <saved theme>/);
assert.match((await run(["theme", "--help"])).stdout, /rokku theme \[preview/);
assert.doesNotMatch(set.stdout, /Already set, unchanged/);
assert.match((await run(["theme", "set", "semantic/color/accent=#FF6600", "--verbose"])).stdout, /Already set, unchanged: semantic\/color\/accent/);
// a key repaired in several steps is one line, from where it started to where it ended
themeResult.readability_adjustments[0].reason = "color.text.primary on color.background.page in light mode: lightness gap 12, needs 30";
themeResult.readability_adjustments.push({key: "semantic/color/text", from: "#111", to: "#000", reason: "second"});
const merged = (await run(["theme", "set", "semantic/color/accent=#FF6600"])).stdout;
assert.equal(merged.match(/Adjusted for readability/g).length, 1);
assert.match(merged, /semantic\/color\/text from #eee to #000 \(color\.text\.primary on color\.background\.page in light mode: lightness gap 12, needs 30\)\n/);
themeResult.readability_adjustments.pop(); delete themeResult.readability_adjustments[0].reason;
assert.deepEqual(JSON.parse((await run(["theme", "set", "semantic/color/accent=#FF6600", "--raw"])).stdout), themeResult);
const fileDir = mkdtempSync(join(tmpdir(), "rokku-theme-"));
const changesFile = join(fileDir, "changes.json");
writeFileSync(changesFile, JSON.stringify({changes: [{key: "semantic/color/accent", value: "#123456"}], reset_keys: ["semantic/color/old"]}));
assert.equal((await run(["theme", "set", "--file", changesFile])).code, 0);
assert.deepEqual(last("POST /v1/design-tokens/current/apply").body.changes, [{key: "semantic/color/accent", value: "#123456"}]);
await run(["theme", "set", "--file", changesFile, "--name", "Sea"]);
assert.equal(last("POST /v1/design-tokens/current/apply").body.name, "Sea");
// export writes the changed keys as a file set --file takes back
const exportFile = join(fileDir, "export.json");
valuesResult.edited = ["semantic/color/accent", "gone"]; valuesResult.values.hex["semantic/color/accent"] = "#ABCDEF";
assert.equal(JSON.parse((await run(["theme", "export"])).stdout).changes.length, 1);
assert.match((await run(["theme", "export", exportFile])).stdout, /to .*export\.json\. Set them again with: rokku theme set --file/);
assert.deepEqual(JSON.parse(readFileSync(exportFile, "utf8")), {changes: [{key: "semantic/color/accent", value: "#ABCDEF"}]});
valuesResult.edited = []; delete valuesResult.values.hex["semantic/color/accent"];
// --write-back puts the values the theme now has into the file, repaired keys included
const writeBackFile = join(fileDir, "write-back.json");
writeFileSync(writeBackFile, JSON.stringify({changes: [{key: "semantic/color/accent", value: "#123456"}], reset_keys: ["semantic/color/old"]}));
Object.assign(valuesResult.values.hex, {"semantic/color/accent": "#ABCDEF", "semantic/color/text": "#111111"});
const wroteBack = await run(["theme", "set", "--file", writeBackFile, "--write-back"]);
assert.equal(wroteBack.code, 0, wroteBack.stderr);
assert.deepEqual(JSON.parse(readFileSync(writeBackFile, "utf8")), {changes: [{key: "semantic/color/accent", value: "#ABCDEF"},
  {key: "semantic/color/text", value: "#111111"}], reset_keys: ["semantic/color/old"]});
delete valuesResult.values.hex["semantic/color/accent"]; delete valuesResult.values.hex["semantic/color/text"];
assert.equal((await run(["theme", "set", "semantic/color/accent=#FF6600", "--write-back"])).code, 64);
await run(["theme", "set", "semantic/backgrounds/background.page/light={}", "--keep-overlay"]);
assert.equal(last("POST /v1/design-tokens/current/apply").body.keep_overlay_opacity, true);
await run(["theme", "set", "semantic/backgrounds/background.page/light={}"]);
assert.ok(!("keep_overlay_opacity" in last("POST /v1/design-tokens/current/apply").body));
// Sharing a saved theme waits while its images are packed, then prints the code.
const sharePreload = join(fileDir, "share-timing.mjs");
writeFileSync(sharePreload, `import {SHARE_POLL} from ${JSON.stringify(pathToFileURL(resolve("lib/commands/themes.mjs")).href)}; SHARE_POLL.interval = 5;`);
const shareRun = args => run(args, "", {NODE_OPTIONS: `--import=${sharePreload}`});
const shared = await shareRun(["theme", "share", "calm", "--images", "--price", "3"]);
assert.equal(shared.code, 0, shared.stderr);
assert.deepEqual(last("POST /v1/design-token-themes/{theme_id}/share").body, {include_images: true, price_credits: 3});
assert.equal(last("POST /v1/design-token-themes/{theme_id}/share").params.theme_id, themes[0].theme_id);
assert.match(shared.stdout, /Shared "Calm": K7Q2MX  https:\/\/rokku\.test\/t\/K7Q2MX  \(free\)  without your images\n.*rokku theme add K7Q2MX/);
await shareRun(["theme", "share", "Calm"]);
assert.equal(last("POST /v1/design-token-themes/{theme_id}/share").body, undefined);
const reshared = await shareRun(["theme", "share", "Calm", "--price", "9"]);
assert.equal(reshared.code, 4); assert.match(reshared.stderr, /already shared with other terms.*rokku theme share "Calm" --off/s);
assert.equal((await shareRun(["theme", "share", "Calm", "--price", "-1"])).code, 64);
const unshared = await shareRun(["theme", "share", "Calm", "--off"]);
assert.equal(last("POST /v1/theme-shares/{code}/withdraw").params.code, "K7Q2MX");
assert.match(unshared.stdout, /Stopped sharing "Calm" \(K7Q2MX\)/);
assert.match((await run(["theme", "shares"])).stdout, /Calm\s+K7Q2MX\s+ready\s+free/);
const liveShare = themeShare; themeShare = null;
assert.match((await shareRun(["theme", "share", "Calm", "--off"])).stdout, /"Calm" has no live share link\./);
themeShare = liveShare;
// Adding a shared theme retries with the same key while its images are packed.
const added = await shareRun(["theme", "add", "k7q2mx"]);
assert.equal(added.code, 0, added.stderr);
assert.equal(added.stdout, 'Added "Dusk 2" to your saved themes. Switch to it with: rokku theme apply "Dusk 2"');
const adds = api.requests.filter(r => r.route === "POST /v1/theme-shares/{code}/add");
assert.equal(adds.length, 2); assert.equal(adds[0].headers["idempotency-key"], adds[1].headers["idempotency-key"]);
assert.match((await run(["theme", "add", "PAID"])).stderr, /costs 5 credits\. Add it from chat in the Rokku App/);
assert.match((await run(["theme", "add", "OLDAPP"])).stderr, /needs a newer Rokku App/);
assert.equal(api.requests.filter(r => r.route === "POST /v1/theme-shares/{code}/add").length, 2);
const applyCount = api.requests.filter(request => request.route === "POST /v1/design-tokens/current/apply").length;
const topLevelFile = await run(["theme", "--file", changesFile, "--name", "Sea"]);
assert.equal(topLevelFile.code, 0, topLevelFile.stderr);
assert.equal(api.requests.filter(request => request.route === "POST /v1/design-tokens/current/apply").length, applyCount + 1);
assert.equal(last("POST /v1/design-tokens/current/apply").body.name, "Sea");
assert.equal((await run(["theme", "set", "--file", "-"], '{"semantic/color/accent":"#abcdef"}')).code, 0);
assert.deepEqual(last("POST /v1/design-tokens/current/apply").body.changes, [{key: "semantic/color/accent", value: "#abcdef"}]);
assert.equal(Object.hasOwn(last("POST /v1/design-tokens/current/apply").body, "name"), false);
assert.equal((await run(["theme", "set"])).code, 64);
assert.equal((await run(["theme", "generate", "--accent", "#AABBCC", "--neutral", "warm", "--tinted-background", "--contrast", "high"])).code, 0);
assert.deepEqual(last("POST /v1/design-tokens/current/generate").body, {expected_revision: 11, expected_system_version: 2,
  accent: "#AABBCC", neutral: "warm", tinted_background: true, contrast: "high"});
await run(["theme", "generate", "--accent", "#AABBCC", "--neutral", "warm", "--name", "Sea"]);
assert.equal(last("POST /v1/design-tokens/current/generate").body.name, "Sea");
themeConflict = true;
const conflict = await run(["theme", "set", "semantic/color/accent=#abc"]);
assert.equal(conflict.code, 4);
assert.equal(conflict.stderr, "rokku: The theme changed since you read it (now revision 13). Read it again with rokku theme values, then retry.");
themeConflict = "body";
assert.equal((await run(["theme", "set", "semantic/color/accent=#abc"])).code, 4);
themeConflict = false;
assert.match((await run(["theme", "image", "list"])).stdout, /mark.*drawing.*8.*9.*semantic\/image\/logo.*asset-1/);
const svg = join(fileDir, "mark.svg"), photo = join(fileDir, "photo.png");
writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="9"></svg>');
writeFileSync(photo, png);
assert.equal((await run(["theme", "image", "add", svg])).code, 0);
assert.deepEqual(last("POST /v1/theme-assets").body, {label: "mark", svg: readFileSync(svg, "utf8")});
assert.equal((await run(["theme", "image", "add", photo, "--label", "portrait"])).code, 0);
assert.equal(last("POST /v1/agents/{agent_id}/attachments").body.size_bytes, png.length);
assert.deepEqual(uploaded, png);
assert.equal(last("POST /v1/agents/{agent_id}/attachments/{attachment_id}/complete").body.size_bytes, png.length);
assert.deepEqual(last("POST /v1/theme-assets").body, {label: "portrait", attachment_id: attachmentId});
assert.equal((await run(["theme", "image", "add", changesFile])).code, 64);
const generated = await run(["theme", "image", "generate", "a", "sleeping", "cat", "--kind", "subject", "--colors", "#112233, #445566"]);
assert.equal(generated.code, 0, generated.stderr);
assert.match(generated.stdout, /^Added ".*" to your theme images \(/);
const generateCall = last("POST /v1/theme-assets:generate");
assert.deepEqual(generateCall.body, {label: "a sleeping cat", prompt: "a sleeping cat", kind: "subject", exact_colors: ["#112233", "#445566"]});
assert.ok(generateCall.headers["idempotency-key"]);
await run(["theme", "image", "generate", "dusk sky", "--kind", "background", "--label", "Dusk", "--aspect-ratio", "9:16"]);
assert.deepEqual(last("POST /v1/theme-assets:generate").body, {label: "Dusk", prompt: "dusk sky", kind: "background", aspect_ratio: "9:16"});
assert.equal(last("GET /v1/theme-assets/generations/{generation_id}").params.generation_id, "gen-1");
generationPolls = 0; generationOutcome = "failed";
const failedGeneration = await run(["theme", "image", "generate", "a cat", "--kind", "subject"]);
assert.equal(failedGeneration.code, 1);
assert.equal(failedGeneration.stderr.trim(), "rokku: The image could not be generated (credit_exhausted).");
assert.equal((await run(["theme", "image", "generate", "a cat"])).code, 64);
assert.equal((await run(["theme", "image", "generate", "--kind", "subject"])).code, 64);

assert.equal((await run(["theme", "image", "remove", "asset-1"])).code, 64);
assert.equal(last("DELETE /v1/theme-assets/{asset_id}"), undefined);
assert.equal((await run(["theme", "image", "remove", "asset-1", "--yes"])).code, 0);
assert.equal(last("DELETE /v1/theme-assets/{asset_id}").params.asset_id, "asset-1");
tokens = {...tokens, theme: {kind: "system", is_modified: true}};
assert.match((await run(["theme"])).stdout, /a changed theme, not named or saved yet/);
tokens = {...tokens, theme: {kind: "builtin", id: "dot", name: "dot", is_modified: true}};
assert.match((await run(["theme"])).stdout, /"dot", changed and not saved yet/);
tokens = {...tokens, theme: {kind: "saved", id: themes[0].theme_id, is_modified: true}};
assert.match((await run(["theme"])).stdout, /a changed theme, not named or saved yet \(from "Calm"\)/);
tokens = {...tokens, theme: {kind: "builtin", id: "dot", name: "Sea", is_modified: true}};
assert.match((await run(["theme"])).stdout, /"Sea", changed and not saved yet/);

// Guide files come from the response, replace old files, and retain the approved display order.
const guideDir = mkdtempSync(join(tmpdir(), "rokku-guide-"));
const guideRoot = join(guideDir, ".rokku/card-guide");
mkdirSync(guideRoot, {recursive: true});
writeFileSync(join(guideRoot, "stale.md"), "old");
const guided = await run(["card-guide", guideDir]);
assert.equal(guided.code, 0, guided.stderr);
assert.equal(guided.stdout, `Wrote what the Rokku agent reads before it makes a Home card, into ${guideRoot}/:
  CardDesign.md          how a Home card should look
  RN/GenerationGuide.md  the card contract: sizes, hooks, data, actions
  RN/Components.d.ts     every component and its props
  theme-facts.md         the user's current theme
  extra.md`);
for (const file of guide.files) assert.equal(readFileSync(join(guideRoot, file.path), "utf8"), file.text);
assert.equal(readFileSync(join(guideRoot, "theme-facts.md"), "utf8"), facts.text);
assert.ok(!existsSync(join(guideRoot, "stale.md")));
assert.equal((await run(["card-guide", guideDir, "--bogus"])).code, 64);
assert.equal((await run(["card-guide", guideDir, "extra"])).code, 64);
const goodGuide = guide;
guide = {...guide, files: [{path: "../escape.md", text: "outside"}]};
assert.equal((await run(["card-guide", guideDir])).code, 1);
assert.ok(!existsSync(join(guideDir, ".rokku/escape.md")));
assert.equal(readFileSync(join(guideRoot, "CardDesign.md"), "utf8"), "Design a card");
guide = {status: 503, body: {code: 5000, data: null, error: {message: "Unavailable", details: {reason: "generation_bundle_unavailable"}}}};
const unavailable = await run(["card-guide", guideDir]);
assert.equal(unavailable.code, 5);
assert.match(unavailable.stderr, /Not written: the card guide is not available right now\. Try again in a while\./);
assert.equal(readFileSync(join(guideRoot, "CardDesign.md"), "utf8"), "Design a card");
const absentGuide = join(guideDir, "absent");
assert.equal((await run(["card-guide", absentGuide])).code, 5);
assert.ok(!existsSync(absentGuide));
guide = goodGuide;
const creationGuideRoot = join(guideDir, ".rokku/guide");
mkdirSync(creationGuideRoot, {recursive: true});
writeFileSync(join(creationGuideRoot, "stale.md"), "old");
const written = await run(["guide", guideDir]);
assert.equal(written.code, 0, written.stderr);
for (const file of artifactGuide.files) assert.equal(readFileSync(join(creationGuideRoot, file.path), "utf8"), file.text);
assert.ok(!existsSync(join(creationGuideRoot, "stale.md")));
assert.match(written.stdout, /Wrote the Creation guide/);
const goodArtifactGuide = artifactGuide;
artifactGuide = {files: [{path: "../escape.md", text: "outside"}]};
assert.equal((await run(["guide", guideDir])).code, 1);
assert.ok(!existsSync(join(guideDir, ".rokku/escape.md")));
artifactGuide = goodArtifactGuide;
factsResult = failure(500, 5000, "no facts");
assert.equal((await run(["card-guide", absentGuide])).code, 5);
assert.ok(!existsSync(absentGuide));
factsResult = facts;
const tokenText = await run(["theme", "show", "--tokens"]);
assert.equal(tokenText.code, 0, tokenText.stderr);
assert.equal(tokenText.stdout, facts.text.trim());
assert.deepEqual(JSON.parse((await run(["theme", "show", "--tokens", "--raw"])).stdout), facts);

// checks for a creation not created yet
const draft = mkdtempSync(join(tmpdir(), "rokku-new-"));
writeFileSync(join(draft, "manifest.json"), JSON.stringify({schema_version: 2, mime_type: "text/html", entrypoint: "index.html", assets: ["index.html"]}));
writeFileSync(join(draft, "index.html"), "<p>hi</p>");
const plainChecked = await run(["check", "--new", draft, "--title", "Hello"]);
assert.match(plainChecked.stdout, /Hello: source passes/);
assert.match(plainChecked.stdout, new RegExp(`No Home card yet\\. To add one, read rokku card-guide ${draft} first, then write Card\\.tsx\\.`));
assert.deepEqual(Object.keys(last("POST /v1/agents/{agent_id}/artifacts:check").body.files), ["index.html"]);
assert.equal(last(CHECK_NEW).body.render, true);
// a Card.tsx the manifest does not name is pointed out; rn_card without rn_source is refused before sending
const unnamedCard = mkdtempSync(join(tmpdir(), "rokku-card-"));
writeFileSync(join(unnamedCard, "index.html"), "<p>hi</p>");
writeFileSync(join(unnamedCard, "Card.tsx"), "export default () => null;");
const pageOnly = {schema_version: 2, mime_type: "text/html", entrypoint: "index.html", assets: ["index.html"]};
writeFileSync(join(unnamedCard, "manifest.json"), JSON.stringify(pageOnly));
assert.match((await run(["check", "--new", unnamedCard, "--no-render"])).stdout, /Card\.tsx is not sent: manifest\.json has no rn_source\. Add "rn_source": "Card\.tsx"/);
const checksBefore = api.requests.filter(r => r.route === CHECK_NEW).length;
writeFileSync(join(unnamedCard, "manifest.json"), JSON.stringify({...pageOnly, rn_card: {sizes: ["m"]}}));
const missingSource = await run(["check", "--new", unnamedCard, "--no-render"]);
assert.equal(missingSource.code, 64); assert.match(missingSource.stderr, /rn_card but no rn_source; add "rn_source": "Card\.tsx"/);
assert.equal(api.requests.filter(r => r.route === CHECK_NEW).length, checksBefore);
mkdirSync(join(draft, ".rokku/renders"), {recursive: true});
writeFileSync(join(draft, ".rokku/renders/stale.png"), "stale");
writeFileSync(join(draft, ".rokku/notes.md"), "local only");
await run(["check", "--new", draft, "--no-render"]);
assert.ok(!("render" in last(CHECK_NEW).body));
assert.deepEqual(Object.keys(last(CHECK_NEW).body.files), ["index.html"]);
for (const invalid of ["not json", "null", "[]", '{"a":{}}', '{"a":[null]}', '{"a":[{}]}', '{"a":[{"value":[]}]}', '{"a":[{"value":null}]}',
  JSON.stringify({a: Array.from({length: 11}, () => ({value: {}})), b: Array.from({length: 10}, () => ({value: {}}))})]) {
  for (const args of [["--new", draft], ["Ping", draft]]) {
    const before = api.requests.length;
    assert.equal((await run(["check", ...args, "--records", "-"], invalid)).code, 64);
    assert.equal(api.requests.length, before, "invalid examples send nothing, including creation lookup");
  }
}
const examples = {items: [{value: {title: "Example"}, record_id: "example", sort_key: "1"}]};
const examplesFile = join(draft, "examples.json");
writeFileSync(examplesFile, JSON.stringify(examples));
assert.equal((await run(["check", "--new", draft, "--records", examplesFile])).code, 0);
assert.deepEqual(last(CHECK_NEW).body.preview_records, examples);
assert.equal((await run(["check", "--new", draft, "--records", "-"], JSON.stringify(examples))).code, 0);
assert.deepEqual(last(CHECK_NEW).body.preview_records, examples);
assert.equal((await run(["check", "--new", draft, "--no-render", "--records", "missing.json"])).code, 0);
assert.ok(!("preview_records" in last(CHECK_NEW).body));

// Owner data: one page per collection, sampled round-robin with no more than 20 records in total.
let recordsFail = false, emptyRecords = false;
const dataRequests = [];
const gateway = createServer((request, response) => {
  const url = new URL(request.url, "http://x");
  response.setHeader("Content-Type", "application/json");
  if (url.pathname === "/") {
    response.setHeader("Set-Cookie", "session=test");
    return response.end(JSON.stringify({csrf_token: "csrf", expires_at: new Date(Date.now() + 3600_000).toISOString()}));
  }
  dataRequests.push(request.url);
  if (recordsFail) { response.statusCode = 403; return response.end(JSON.stringify({kind: "forbidden"})); }
  const records = emptyRecords ? [] : [{deleted: true, value: {}}, ...Array.from({length: 25}, (_, i) => ({value: {i}, record_id: `${i}`, sort_key: `${i}`, revision: 1}))];
  response.end(JSON.stringify({records, next: {id: "next-page"}}));
});
await new Promise(done => gateway.listen(0, "127.0.0.1", done));
PING.app_url = `http://127.0.0.1:${gateway.address().port}`;
const manifest = JSON.parse(readFileSync(join(draft, "manifest.json"), "utf8"));
writeFileSync(join(draft, "manifest.json"), JSON.stringify({...manifest, data_collections: [{name: "a"}, {name: "b"}, {name: "c"}]}));
assert.equal((await run(["check", "Ping", draft])).code, 0);
assert.deepEqual([...dataRequests].sort(), ["/api/records/a", "/api/records/b", "/api/records/c"]);
const sampled = last(CHECK_EXISTING).body.preview_records;
assert.deepEqual(Object.values(sampled).map(rows => rows.length), [7, 7, 6]);
assert.deepEqual(sampled.a[0], {value: {i: 0}, record_id: "0", sort_key: "0"});
assert.equal(last(CHECK_EXISTING).body.render, true);
let reads = dataRequests.length;
await run(["check", "Ping", draft, "--no-render"]);
assert.equal(dataRequests.length, reads);
assert.ok(!("render" in last(CHECK_EXISTING).body));
await run(["check", "Ping", draft, "--records", examplesFile]);
assert.equal(dataRequests.length, reads);
assert.deepEqual(last(CHECK_EXISTING).body.preview_records, examples);
recordsFail = true;
const unreadable = await run(["check", "Ping", draft]);
assert.equal(unreadable.code, 0);
assert.match(unreadable.stderr, /Could not read this Creation's current records: .*\. Rendering without data\./);
assert.ok(!("preview_records" in last(CHECK_EXISTING).body));
recordsFail = false; emptyRecords = true;
await run(["check", "Ping", draft]);
assert.ok(!("preview_records" in last(CHECK_EXISTING).body));
emptyRecords = false;

// Use the same CLI with shorter polling constants, without adding a user-facing configuration flag.
const preload = join(draft, "render-timing.mjs");
const renderRun = (args, input, timeout = 5000) => {
  writeFileSync(preload, `import {RENDER_POLL} from ${JSON.stringify(pathToFileURL(resolve("lib/source.mjs")).href)}; RENDER_POLL.interval = 5; RENDER_POLL.timeout = ${timeout};`);
  return run(args, input, {NODE_OPTIONS: `--import=${preload}`});
};
checkRender = {render_id: "render-one", status: "pending"};
const renderedView = {render_id: "render-one", status: "rendered", records: "ignored", shots: [shot], notes: ["Backend note, unchanged."]};
renderViews = [{status: "pending"}, renderedView];
const rendered = await renderRun(["check", "--new", draft]);
assert.equal(rendered.code, 0, rendered.stderr);
assert.equal(rendered.stdout, `${draft.split("/").at(-1)}: source passes the publication checks. Publish it with: rokku create ${draft} --note "…"
No Home card yet. To add one, read rokku card-guide ${draft} first, then write Card.tsx.
Rendered with the user's current theme and no data, so parts that show data are in their empty state:
  ${draft}/.rokku/renders/page_first.png
These are browser renders, close to what the phone draws; text in the system font may wrap slightly differently there.
Backend note, unchanged.`);
assert.deepEqual(readFileSync(join(draft, ".rokku/renders/page_first.png")), png);
assert.deepEqual(readdirSync(join(draft, ".rokku/renders")), ["page_first.png"]);
assert.equal(last(SHOT).headers.authorization, "Bearer a");
assert.equal(last(SHOT).params.render_id, "render-one");
renderViews = [{...renderedView, status: "partial", shots: [shot, {...shot, surface: "home_small", sha256: "bad"}]}];
const partial = await renderRun(["check", "Ping", draft]);
assert.equal(partial.code, 0);
assert.match(partial.stdout, /a few of this Creation's current records/);
assert.deepEqual(readdirSync(join(draft, ".rokku/renders")), ["page_first.png"]);
const exampleRender = await renderRun(["check", "Ping", draft, "--records", examplesFile]);
assert.equal(exampleRender.code, 0);
assert.match(exampleRender.stdout, /the example records you passed/);
renderViews = [{...renderedView, status: "partial", shots: [{...shot, sha256: "bad"}]}];
const badSha = await renderRun(["check", "--new", draft]);
assert.equal(badSha.code, 0);
assert.match(badSha.stdout, /Not rendered: the render did not finish \(failed\). The checks above still apply./);
assert.deepEqual(readdirSync(join(draft, ".rokku/renders")), []);
for (const status of ["busy", "unavailable"]) {
  checkRender = {status};
  const before = api.requests.filter(r => r.route === RENDER).length;
  const result = await renderRun(["check", "--new", draft]);
  assert.equal(result.code, 0);
  assert.ok(result.stdout.endsWith(status === "busy"
    ? "Not rendered: another render for this account is still running. Run check again in a minute."
    : "Not rendered: rendering is not available right now. The checks above still apply."));
  assert.equal(api.requests.filter(r => r.route === RENDER).length, before);
}
checkRender = {render_id: "render-one", status: "pending"};
for (const status of ["failed", "timeout", "pending"]) {
  renderViews = [{status}];
  const result = await renderRun(["check", "--new", draft], undefined, status === "pending" ? 50 : 5000);
  assert.equal(result.code, 0);
  assert.ok(result.stdout.endsWith(`Not rendered: the render did not finish (${status === "failed" ? "failed" : "timeout"}). The checks above still apply.`));
}
for (const failureView of [failure(500, 5000, "poll failed"), {disconnect: true}]) {
  renderViews = [failureView];
  const pollFailure = await renderRun(["check", "--new", draft]);
  assert.equal(pollFailure.code, 0);
  assert.match(pollFailure.stdout, /did not finish \(failed\)/);
}
renderViews = [renderedView];
for (const mode of [true, "network"]) {
  shotFailure = mode;
  const downloadFailure = await renderRun(["check", "--new", draft]);
  assert.equal(downloadFailure.code, 0);
  assert.match(downloadFailure.stdout, /did not finish \(failed\)/);
}
shotFailure = false;
const pollsBeforeFailure = api.requests.filter(r => r.route === RENDER).length;
await renderRun(["check", "--new", draft, "--no-render"]);
assert.equal(api.requests.filter(r => r.route === RENDER).length, pollsBeforeFailure);
checkErrors = [{path: "index.html", message: "needs the theme contract"}];
const failed = await run(["check", "--new", draft]);
assert.equal(api.requests.filter(r => r.route === RENDER).length, pollsBeforeFailure);
assert.equal(failed.code, 6); assert.match(failed.stderr, /needs the theme contract/);
checkErrors = [];
writeFileSync(join(draft, "Card.tsx"), "export default function Card() { return null; }");
writeFileSync(join(draft, "manifest.json"), JSON.stringify({...JSON.parse(readFileSync(join(draft, "manifest.json"), "utf8")),
  rn_source: "Card.tsx", rn_card: {sizes: ["m", "l"]}}));
renderViews = [{...renderedView, shots: [{...shot, surface: "home_small"}, {...shot, surface: "home_large"}]}];
const cardChecked = await renderRun(["check", "--new", draft]);
assert.equal(cardChecked.code, 0, cardChecked.stderr);
assert.doesNotMatch(cardChecked.stdout, /card-guide/);
assert.match(cardChecked.stdout, /home_m_card\.png/);
assert.match(cardChecked.stdout, /home_l_wide\.png/);
assert.deepEqual(readdirSync(join(draft, ".rokku/renders")), ["home_l_wide.png", "home_m_card.png"]);

// A source over 32 MiB is refused before anything is sent: Rokku would cut the upload off mid-way,
// which fetch reports as a dropped connection.
const large = mkdtempSync(join(tmpdir(), "rokku-large-"));
writeFileSync(join(large, "manifest.json"), JSON.stringify({schema_version: 2, mime_type: "application/vnd.rokku.static-app+tar", entrypoint: "index.html", assets: ["index.html", "photo.jpg"]}));
writeFileSync(join(large, "index.html"), "<p>big</p>");
writeFileSync(join(large, "photo.jpg"), Buffer.alloc(33 * 1024 * 1024, 7));
const sent = api.requests.length;
for (const args of [["check", "--new", large], ["create", large, "--note", "A big page"], ["push", "Ping", large, "--note", "Bigger", "--base", "3"]]) {
  const refused = await run(args);
  assert.equal(refused.code, 6, args.join(" "));
  assert.match(refused.stderr, /This request is too large \([\d,]+ bytes; at most 45,787,820\)\. A Creation's source is sent base64-encoded in one request, so it can be at most 32 MiB\..*Nothing was sent\./);
}
assert.equal(api.requests.filter((r, i) => i >= sent && r.route.startsWith("POST ") && r.route.includes("/artifacts")).length, 0, "nothing is uploaded");

gateway.closeAllConnections(); gateway.close();
upload.closeAllConnections(); upload.close();
api.close();
console.log("ok — creation lifecycle, Home and theme commands");
