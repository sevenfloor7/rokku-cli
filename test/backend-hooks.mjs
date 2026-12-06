import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync, readFileSync, writeFileSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {fakeApi} from "./fake-api.mjs";

const AVATAR = "GET /v1/agents/{agent_id}/avatar";
const CREATE = "POST /v1/agents/{agent_id}/avatar/tasks";
const TASK = "GET /v1/agents/{agent_id}/avatar/tasks/{task_id}";
const CONTENT = "GET /v1/agents/{agent_id}/attachments/{attachment_id}/content";
const PREVIEW = "POST /v1/theme-previews";
const VIEW = "GET /v1/theme-previews/{render_id}";
const SHOT = "GET /v1/theme-previews/{render_id}/shots/{surface}";
const SHARE = "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/share";
const PUT = "PUT /v1/agents/{agent_id}/artifacts/{artifact_id}/share";
const REMOVE = "DELETE /v1/agents/{agent_id}/artifacts/{artifact_id}/members/{member_id}";
const PATCH = "PATCH /v1/home/artifacts/{artifact_id}";
const HOME_PREVIEW = "POST /v1/home/artifacts/{artifact_id}/preview";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const creation = {artifact_id: "own", title: "My card", latest_version: 2};
const creations = {"GET /v1/agents/{agent_id}/artifacts": () => ({items: [creation], next_cursor: null})};
const error = (reason, status = 422, code = 1001) => ({status, body: {code, data: null, error: {message: "Backend refusal", details: {reason}}}});
const temp = () => mkdtempSync(join(tmpdir(), "rokku-hooks-"));
async function withApi(handlers, fn) {
  const api = await fakeApi(handlers);
  try { await fn(api); } finally { api.close(); }
}
const success = result => assert.equal(result.code, 0, result.stderr);

test("avatar show builtin, generated, raw and save", async () => {
  let avatar = {source: "builtin", version: 0};
  await withApi({[AVATAR]: () => ({avatar}),
    "GET /v1/agents/{agent_id}/avatar/content/{version}/{asset}": r => ({raw: png, contentType: r.params.asset === "idle" ? "image/webp" : "image/png"})}, async a => {
    assert.equal((await a.run(["avatar"])).stdout, "Rokku uses its default look.");
    assert.equal((await a.run(["avatar", "show", "--save", temp()])).stdout, "Rokku uses its default look; there are no pictures to save.");
    avatar = {source: "generated", version: 8};
    assert.deepEqual(JSON.parse((await a.run(["avatar", "show", "--raw"])).stdout), avatar);
    const dir = temp(), result = await a.run(["avatar", "show", "--save", dir]);
    success(result);
    assert.match(result.stdout, /Rokku's avatar is version 8\. Its pictures: base, idle, thinking, working, blocked, hello\./);
    assert.deepEqual(readdirSync(dir), ["base.png", "blocked.png", "hello.png", "idle.webp", "thinking.png", "working.png"]);
    assert.deepEqual(readFileSync(join(dir, "base.png")), png);
  });
});

test("avatar generate polls all active states and downloads attachment ids", async () => {
  const states = ["running", "waiting", "completed"], dir = temp();
  await withApi({[CREATE]: () => ({task_id: "task-123456", operation: "generate", state: "queued"}),
    [TASK]: () => ({task_id: "task-123456", operation: "generate", state: states.shift(), candidates: [{candidate_id: "pick-me", attachment_id: "download-me"}]}),
    [CONTENT]: () => ({raw: png, contentType: "image/png"})}, async a => {
    const result = await a.run(["avatar", "generate", "otter", "--count", "2", "--out", dir]);
    success(result);
    assert.deepEqual(a.last(CREATE).body, {operation: "generate", description: "otter", candidate_count: 2});
    assert.ok(a.last(CREATE).headers["idempotency-key"]);
    assert.equal(a.last(CONTENT).params.attachment_id, "download-me");
    assert.equal(a.last(CONTENT).headers.authorization, "Bearer a");
    assert.equal(result.stdout.split("\n")[1], "Task task-123456 started. Stopping this command won't stop the task; to cancel it, run: rokku task cancel task-123456");
    assert.match(result.stdout, /Only 1 of 2 candidates passed Rokku's checks\./);
    assert.match(result.stdout, /candidate-1.png  \(use it: rokku avatar use pick-me\)/);
    assert.ok(result.stdout.endsWith("Nothing changes until you pick one."));
  });
});

test("avatar default count omitted, completed with no candidates", async () => {
  await withApi({[CREATE]: () => ({task_id: "empty", operation: "generate", state: "completed", candidates: []})}, async a => {
    const result = await a.run(["avatar", "generate", "cat"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout.split("\n")[1], "Task empty started. Stopping this command won't stop the task; to cancel it, run: rokku task cancel empty");
    assert.match(result.stdout, /Making 3 avatar candidates/);
    assert.deepEqual(a.last(CREATE).body, {operation: "generate", description: "cat"});
    assert.match(result.stderr, /None of the candidates passed Rokku's checks; nothing changed\. Try again, perhaps with a different description or picture\./);
  });
});

for (const args of [["use", "pick-me"], ["use", "--describe", "cat"], ["wait", "selected"]]) test(`avatar ${args.join(" ")}`, async () => {
  const task = {task_id: "selected", state: "completed", operation: "select", avatar_version: 9};
  await withApi({[CREATE]: () => task, [TASK]: () => task, [AVATAR]: () => ({avatar: {source: "generated", version: 8}})}, async a => {
    const result = await a.run(["avatar", ...args]); success(result);
    if (args[0] === "use") assert.equal(result.stdout.split("\n")[1], "Task selected started. Stopping this command won't stop the task; to cancel it, run: rokku task cancel selected");
    else assert.doesNotMatch(result.stdout, /Stopping this command won't/);
    assert.ok(result.stdout.endsWith("Rokku's new avatar is live (version 9). Rokku sees it from its next reply."));
    if (args[0] === "use") assert.deepEqual(a.last(CREATE).body, args[1] === "pick-me" ? {operation: "select", candidate_id: "pick-me"} : {operation: "select", description: "cat"});
  });
});

test("avatar use of the candidate that is already the avatar changes nothing", async () => {
  const task = {task_id: "same", state: "completed", operation: "select", avatar_version: 9};
  await withApi({[CREATE]: () => task, [AVATAR]: () => ({avatar: {source: "generated", version: 9}})}, async a => {
    const result = await a.run(["avatar", "use", "pick-me"]); success(result);
    assert.match(result.stdout, /^Making that candidate Rokku's avatar\. If it hasn't been Rokku's avatar before, animating it takes a few minutes and uses Rokku credits\./);
    assert.ok(result.stdout.endsWith("That candidate is already Rokku's avatar (version 9); nothing changed."));
  });
});

for (const [state, failure, text, exit] of [
  ["running", null, "Still working on it. Check again with: rokku avatar wait t  (cancel with: rokku task cancel t)", 2],
  ["failed", {reason: "render_failed", failed_states: ["idle", "hello"]}, "The avatar task failed: render_failed. Could not make: idle, hello.", 1],
  ["failed", null, "The avatar task failed.", 1],
  ["cancelled", null, "The avatar task was cancelled.", 1],
]) test(`avatar wait ${state} ${!!failure}`, async () => {
  await withApi({[TASK]: () => ({task_id: "t", operation: "select", state, failure})}, async a => {
    const result = await a.run(["avatar", "wait", "t", "--timeout", "0"]);
    assert.equal(result.code, exit); assert.ok((result.stdout + result.stderr).includes(text));
  });
});

const referenceError = "Rokku couldn't use that picture as a reference. Use a PNG, JPEG or WebP file up to 16 MB.";
for (const [reason, text] of Object.entries({credit_exhausted: "Not enough Rokku credits left to make an avatar; nothing changed.",
  avatar_task_running: "Rokku is already working on an avatar. Wait for that one to finish, then try again.",
  avatar_candidate_unavailable: "That candidate can't be used. Pick one from your latest rokku avatar generate, or generate new ones.",
  avatar_reference_unavailable: referenceError, avatar_reference_invalid: referenceError})) test(`avatar error ${reason}`, async () => {
  await withApi({[CREATE]: () => error(reason)}, async a => {
    const result = await a.run(["avatar", "generate", "cat"]); assert.equal(result.code, 1); assert.equal(result.stderr, `rokku: ${text}`);
  });
});

test("avatar validates input before creating tasks", async () => {
  await withApi({}, async a => {
    for (const count of ["0", "4", "1.5", "cat"]) {
      const result = await a.run(["avatar", "generate", "cat", "--count", count]);
      assert.equal(result.code, 64); assert.match(result.stderr, /--count is 1, 2 or 3/);
    }
    assert.equal((await a.run(["avatar", "generate"])).code, 64);
    assert.equal((await a.run(["avatar", "use"])).code, 64);
    const file = join(temp(), "bad.gif"); writeFileSync(file, "GIF89a");
    const result = await a.run(["avatar", "generate", "--image", file]);
    assert.equal(result.code, 64); assert.ok(result.stderr.includes(referenceError));
    const large = join(temp(), "large.png");
    writeFileSync(large, Buffer.concat([png, Buffer.alloc(16 * 2**20)]));
    const tooLarge = await a.run(["avatar", "generate", "--image", large]);
    assert.equal(tooLarge.code, 64); assert.ok(tooLarge.stderr.includes(referenceError));
    assert.equal(a.requests.length, 0);
  });
});

test("avatar WebP reference uses uploadImage", async () => {
  const file = join(temp(), "reference.webp"); writeFileSync(file, "RIFF0000WEBPtest");
  await withApi({"POST /v1/agents/{agent_id}/attachments": () => ({attachment: {attachment_id: "ref"}, upload_session: {state: "empty"}}),
    "POST /v1/agents/{agent_id}/attachments/{attachment_id}/complete": () => ({}),
    "GET /v1/agents/{agent_id}/attachments/{attachment_id}": () => ({state: "ready"}),
    [CREATE]: () => ({task_id: "t", operation: "select", state: "completed", avatar_version: 1})}, async a => {
    success(await a.run(["avatar", "use", "--describe", "cat", "--image", file]));
    assert.deepEqual(a.last(CREATE).body, {operation: "select", description: "cat", reference_attachment_id: "ref"});
    assert.equal(a.last("POST /v1/agents/{agent_id}/attachments").body.declared_mime_type, "image/webp");
  });
});

for (const state of ["busy", "unavailable", "rendered", "partial", "failed", "timeout"]) test(`theme preview ${state}`, async () => {
  const dir = temp(), sha256 = createHash("sha256").update(png).digest("hex");
  await withApi({[PREVIEW]: () => ({state: ["busy", "unavailable"].includes(state) ? state : "pending", render_id: "render"}),
    [VIEW]: () => ({state, shots: [{surface: "home_full", sha256}], notes: ["Backend note."]}),
    [SHOT]: () => ({raw: png, contentType: "image/png"})}, async a => {
    const result = await a.run(["theme", "preview", "--out", dir]);
    assert.deepEqual(a.last(PREVIEW).body, {surfaces: ["home", "chat"]});
    if (["rendered", "partial"].includes(state)) {
      success(result); assert.deepEqual(readFileSync(join(dir, "home_full.png")), png);
      assert.match(result.stdout, /Preview \(nothing changed\):/);
      assert.match(result.stdout, /  Note: Backend note\./);
      assert.doesNotMatch(result.stdout, /Previews don.t read/);
      if (state === "partial") assert.match(result.stdout, /Some views didn't render\./);
    } else {
      assert.equal(result.code, 5);
      assert.ok(result.stderr.includes(state === "busy" ? "Another preview or check is still rendering; try again in a minute." : state === "unavailable" ? "Theme previews are not available right now." : `The preview didn't finish (${state}).`));
      if (["failed", "timeout"].includes(state)) assert.match(result.stderr, /Backend note\./);
    }
  });
});

test("theme preview reuses set body, resolves creation and prints readability", async () => {
  const facts = {revision: 3, system_version: 4, value_kinds_version: "vk"};
  await withApi({...creations, "GET /v1/design-tokens/current/facts": () => facts,
    [PREVIEW]: () => ({state: "pending", render_id: "render", repairs: [{key: "text", from: "white", to: "black"}], warnings: [{appearance: "light", foreground: "text", foreground_value: "white", background: "card", background_value: "white"}]}),
    [VIEW]: () => ({state: "rendered", shots: [], notes: []})}, async a => {
    const result = await a.run(["theme", "preview", "chat", "accent=#123456", "--creation", "My card", "--out", temp()]); success(result);
    assert.deepEqual(a.last(PREVIEW).body, {surfaces: ["chat"], artifact_id: "own", theme: {expected_revision: 3, expected_system_version: 4, expected_value_kinds_version: "vk", changes: [{key: "accent", value: "#123456"}], reset_keys: []}});
    assert.match(result.stdout, /Adjusted for readability: text from white to black/);
    assert.match(result.stdout, /Still hard to read in light mode: text \(white\) on card \(white\)/);
    assert.ok(!a.requests.some(r => r.route.endsWith("/apply")));
    const file = join(temp(), "theme.json");
    writeFileSync(file, JSON.stringify({changes: [], reset_keys: ["accent"]}));
    success(await a.run(["theme", "preview", "--creation", "My card", "--file", file, "--out", temp()]));
    assert.deepEqual(a.last(PREVIEW).body.surfaces, []);
    assert.deepEqual(a.last(PREVIEW).body.theme, {expected_revision: 3, expected_system_version: 4, expected_value_kinds_version: "vk", changes: [], reset_keys: ["accent"]});
    const timedOut = await a.run(["theme", "preview", "--timeout", "0", "--out", temp()]);
    assert.equal(timedOut.code, 5); assert.match(timedOut.stderr, /The preview didn't finish \(timeout\)\./);
  });
});

for (const [status, code, reason, exit] of [[200, 1001, "validation_failed", 1], [409, 3001, "version_conflict", 4]]) test(`theme preview error ${reason}`, async () => {
  await withApi({[PREVIEW]: () => error(reason, status, code)}, async a => {
    assert.equal((await a.run(["theme", "preview"])).code, exit);
    assert.equal(a.last(VIEW), undefined);
  });
});

test("home uses layout order and coordinates including shared cards", async () => {
  let layout = {revision: 5, columns: 6, rows: ["A B . . . ."], items: [
    {key: "A", artifact_id: "shared", title: "Z shared", home_size: "s", shared: true, row: 0, column: 0},
    {key: "B", ...creation, home_size: "m", shared: false, row: 0, column: 1}]};
  await withApi({...creations, "GET /v1/home/layout": () => layout,
    "GET /v1/home/artifacts": () => ({revision: 5, items: [{...creation, artifact_version: 2}]}),
    [PATCH]: () => { layout = {...layout, items: layout.items.map(i => i.artifact_id === "own" ? {...i, row: 1, column: 0} : i)}; return {}; },
    [HOME_PREVIEW]: () => ({...layout, revision: 6, preview: true})}, async a => {
    const result = await a.run(["home", "list"]); success(result);
    assert.match(result.stdout, /A\s+Z shared\s+s \(icon\)\s+row 1, column 1\s+shared/);
    assert.match(result.stdout, /B\s+My card\s+m \(card\)\s+row 1, column 2\s+v2/);
    assert.match(result.stdout, /Home on an iPhone \(6 columns\):\n  A B . . . ./);
    assert.deepEqual(JSON.parse((await a.run(["home", "--raw"])).stdout), layout);
    const preview = await a.run(["home", "move", "My card", "--before", "Z shared", "--preview"]); success(preview);
    assert.match(preview.stdout, /Preview only; nothing changed\. Home would look like this:/);
    assert.match(preview.stdout, /My card would be at row 1, column 2\./);
    assert.equal(a.last(PATCH), undefined);
    assert.deepEqual(a.last(HOME_PREVIEW).body, {expected_revision: 5, home_position: "top"});
    const moved = await a.run(["home", "move", "My card", "--slot", "0"]); success(moved);
    assert.equal(a.last(PATCH).body.expected_revision, 5);
    assert.match(moved.stdout, /My card is now at row 2, column 1 of Home\./);
    const patches = a.requests.filter(r => r.route === PATCH).length;
    success(await a.run(["home", "size", "My card", "l", "--preview"]));
    assert.deepEqual(a.last(HOME_PREVIEW).body, {expected_revision: 5, home_size: "l"});
    layout = {...layout, items: layout.items.filter(i => i.artifact_id !== "own")};
    success(await a.run(["home", "add", "My card", "--preview"]));
    assert.deepEqual(a.last(HOME_PREVIEW).body, {expected_revision: 5, artifact_version: 2});
    assert.equal(a.requests.filter(r => r.route === PATCH).length, patches);
  });
});

test("share owner status, nickname, on, off and member removal", async () => {
  let share = {revision: 0, code: null, code_expires_at: null, owner_nickname: null, members: [], members_max: 10};
  await withApi({...creations, [SHARE]: () => share, [PUT]: r => ({...share, code: "ABCD-EFGH-IJKL", code_expires_at: "2026-12-20T00:00:00Z"}), [REMOVE]: () => ({})}, async a => {
    assert.match((await a.run(["share", "My card"])).stdout, /has no share code.*--nickname "<your name>"/);
    const missing = await a.run(["share", "My card", "--on"]); assert.equal(missing.code, 64);
    assert.match(missing.stderr, /The first share code needs the name people will see you as/);
    assert.equal(a.last(PUT), undefined);
    const enabled = await a.run(["share", "My card", "--on", "--nickname", "Me"]); success(enabled);
    assert.deepEqual(a.last(PUT).body, {expected_revision: 0, state: "active", owner_nickname: "Me"});
    assert.equal(enabled.stdout, "People can join My card with this code: ABCD-EFGH-IJKL (expires 2026-12-20).");
    share = {...share, revision: 2, owner_nickname: "Me", code: "ABCD-EFGH-IJKL", code_expires_at: "2026-12-20T00:00:00Z", members: [{member_id: "member", nickname: "Alice", joined_at: "2026-12-06T00:00:00Z"}]};
    const status = await a.run(["share", "My card"]); success(status);
    assert.match(status.stdout, /Share code for My card: ABCD-EFGH-IJKL \(expires 2026-12-20\)\. 1 of 10 people joined\./);
    assert.match(status.stdout, /Alice\s+2026-12-06/);
    assert.match((await a.run(["share", "My card", "--off"])).stdout, /People who already joined keep it; remove them with:/);
    assert.deepEqual(a.last(PUT).body, {expected_revision: 2, state: "revoked"});
    for (const ref of ["Alice", "member"]) {
      assert.equal((await a.run(["share", "My card", "--remove", ref])).stdout, "Removed Alice from My card.");
      assert.equal(a.last(REMOVE).params.member_id, "member"); assert.equal(a.last(REMOVE).query.expected_revision, "2");
    }
    assert.match((await a.run(["share", "My card", "--remove", "Missing"])).stderr, /Missing has not joined My card\./);
    share.code = null;
    assert.doesNotMatch((await a.run(["share", "My card"])).stdout, /--nickname/);
    assert.ok(!a.requests.some(r => r.route.includes("client-capabilities")));
  });
});

test("share translates feature_disabled", async () => {
  await withApi({...creations, [SHARE]: () => error("feature_disabled", 404)}, async a => {
    assert.equal((await a.run(["share", "My card"])).stderr, "rokku: Sharing is not turned on for your Rokku account yet; nothing changed.");
  });
});
