import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync, readFileSync, writeFileSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {deflateSync, inflateSync} from "node:zlib";
import {fakeApi} from "./fake-api.mjs";
import {envelope} from "../lib/core.mjs";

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
const LAYOUT = "GET /v1/home/layout";
const RUNTIME = "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/runtime";
const VERSION = "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/versions/{version}";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const creation = {artifact_id: "own", title: "My card", latest_version: 2};
const creations = {"GET /v1/agents/{agent_id}/artifacts": () => ({items: [creation], next_cursor: null})};
const error = (reason, status = 422, code = 1001) => ({status, body: {code, data: null, error: {message: "Backend refusal", details: {reason}}}});
const temp = () => mkdtempSync(join(tmpdir(), "rokku-hooks-"));
async function withApi(handlers, fn) {
  const api = await fakeApi({[LAYOUT]: () => ({items: []}), "GET /v1/agents/{agent_id}/artifacts": () => ({items: []}), ...handlers});
  try { await fn(api); } finally { api.close(); }
}
const success = result => assert.equal(result.code, 0, result.stderr);

const UPLOAD = "POST /v1/agents/{agent_id}/avatar/uploads";
const uploadStates = {idle: 6, thinking: 6, working: 6, blocked: 6, hello: 4};
const uploaded = {task_id: "uploaded", operation: "upload", state: "completed", avatar_version: 12, candidates: [], failure: null};
const uploadUsage = "Usage: rokku avatar upload <folder | picture.png> [--name <name>] [--style illustration|pixel|grid]";
const uploadHelp = `Making an avatar takes a few minutes and uses the user's Rokku credits. upload publishes pictures you already have, at once and for free. Give it either:
- a folder, as rokku avatar show --save writes it: base.png plus the strips idle.png, thinking.png, working.png and blocked.png (6 frames each) and hello.png (4 frames), frames 288×288 side by side; or
- one 288×288 picture, used for every frame.
Every picture is an RGBA PNG with a transparent background, leaving 8 px clear at the top and 6 px at each side.
--style says how the App scales the frames: illustration (the default) smooths them, pixel and grid keep hard pixel edges; it doesn't redraw anything. --name is stored with the avatar's files and doesn't rename Rokku.
To go back to the default look, ask Rokku with rokku ask.`;
const tooLargeMessage = "The pictures add up to more than 16 MB; make them smaller.";
const marginMessage = "keep the top 8 px and 6 px at each side fully transparent (half-body framing).";
const rgbaMessage = file => `${file} must be an RGBA PNG (8 bits per channel, not interlaced).`;
const cornerMessage = file => `${file} needs a transparent background: its four corners must be fully transparent.`;

// Independent fixtures exercise decoding, including filters and split IDAT chunks.
function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length); chunk.write(type, 4); data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}
function fixturePng(width = 288, height = 288, {pixels = Buffer.alloc(width * height * 4), depth = 8, colour = 6, interlace = 0, filters = [0], padding = 0} = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = depth; header[9] = colour; header[12] = interlace;
  const stride = width * 4, rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = filters[y % filters.length]; rows[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? pixels[y * stride + x - 4] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const corner = y && x >= 4 ? pixels[(y - 1) * stride + x - 4] : 0;
      const distances = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
      const paeth = [left, up, corner][distances.indexOf(Math.min(...distances))];
      rows[y * (stride + 1) + x + 1] = pixels[y * stride + x] - [0, left, up, Math.floor((left + up) / 2), paeth][filter];
    }
  }
  const compressed = deflateSync(rows), middle = Math.floor(compressed.length / 2);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header),
    ...(padding ? [pngChunk("tEXt", Buffer.alloc(padding))] : []),
    pngChunk("IDAT", compressed.subarray(0, middle)), pngChunk("IDAT", compressed.subarray(middle)), pngChunk("IEND", Buffer.alloc(0))]);
}
function uploadFolder() {
  const dir = temp(), files = {base: fixturePng(), ...Object.fromEntries(Object.entries(uploadStates).map(([state, count]) => [state, fixturePng(count * 288)]))};
  for (const [asset, bytes] of Object.entries(files)) writeFileSync(join(dir, `${asset}.png`), bytes);
  return {dir, files};
}

test("PNG round-trip preserves pixels and writes filter 0 with valid CRCs", async () => {
  const {readPng, writePng} = await import("../lib/png.mjs");
  const pixels = Buffer.from(Array.from({length: 9 * 7 * 4}, (_, i) => (i * 73 + Math.floor(i / 7)) % 256));
  const bytes = writePng({width: 9, height: 7, pixels});
  assert.deepEqual(readPng(bytes), {width: 9, height: 7, pixels});
  const idat = [];
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset), type = bytes.toString("ascii", offset + 4, offset + 8);
    const chunk = bytes.subarray(offset, offset + size + 12), data = chunk.subarray(8, -4);
    assert.deepEqual(chunk, pngChunk(type, data));
    if (type === "IDAT") idat.push(data);
    offset += size + 12;
  }
  const rows = inflateSync(Buffer.concat(idat));
  for (let y = 0; y < 7; y++) {
    assert.equal(rows[y * 37], 0);
    assert.deepEqual(rows.subarray(y * 37 + 1, (y + 1) * 37), pixels.subarray(y * 36, (y + 1) * 36));
  }
});

test("PNG reader undoes all five filters and joins IDAT chunks", async () => {
  const {readPng} = await import("../lib/png.mjs");
  const pixels = Buffer.from(Array.from({length: 13 * 10 * 4}, (_, i) => (i * 53 + Math.floor(i / 11)) % 256));
  for (const filter of [0, 1, 2, 3, 4]) assert.deepEqual(readPng(fixturePng(13, 10, {pixels, filters: [filter]})), {width: 13, height: 10, pixels});
});

test("avatar upload folder preserves original bytes and optional name/style", async () => {
  const {dir, files} = uploadFolder();
  await withApi({[UPLOAD]: () => uploaded}, async a => {
    for (const flags of [[], ["--name", "Xiaoke"], ["--style", "pixel"], ["--name", "Xiaoke", "--style", "illustration"], ["--style", "grid"]]) {
      const result = await a.run(["avatar", "upload", dir, ...flags]); success(result);
      assert.equal(result.stdout, "Rokku's new avatar is live (version 12); no credits used. Rokku sees it from its next reply.");
      assert.deepEqual(a.last(UPLOAD).body, {base: files.base.toString("base64"),
        states: Object.fromEntries(Object.keys(uploadStates).map(state => [state, files[state].toString("base64")])),
        ...Object.fromEntries(Array.from({length: flags.length / 2}, (_, i) => [flags[i * 2].slice(2), flags[i * 2 + 1]]))});
      assert.ok(a.last(UPLOAD).headers["idempotency-key"]);
    }
    assert.equal(a.requests.length, 5);
  });
});

test("avatar upload single picture repeats identical frames locally", async () => {
  const pixels = Buffer.alloc(288 * 288 * 4);
  for (let y = 8; y < 288; y++) for (let x = 6; x < 282; x++) pixels.set([x % 256, y % 256, (x + y) % 256, 200], (y * 288 + x) * 4);
  const bytes = fixturePng(288, 288, {pixels, filters: [0, 1, 2, 3, 4]}), file = join(temp(), "portrait.png");
  writeFileSync(file, bytes);
  await withApi({[UPLOAD]: () => uploaded}, async a => {
    const result = await a.run(["avatar", "upload", file]); success(result);
    const {readPng} = await import("../lib/png.mjs");
    assert.equal(a.last(UPLOAD).body.base, bytes.toString("base64"));
    for (const [state, frames] of Object.entries(uploadStates)) {
      const strip = readPng(Buffer.from(a.last(UPLOAD).body.states[state], "base64"));
      assert.equal(strip.width, frames * 288); assert.equal(strip.height, 288);
      for (let y = 0; y < 288; y++) for (let frame = 0; frame < frames; frame++) {
        const start = (y * strip.width + frame * 288) * 4;
        assert.deepEqual(strip.pixels.subarray(start, start + 288 * 4), pixels.subarray(y * 288 * 4, (y + 1) * 288 * 4));
      }
    }
    assert.equal(a.requests.length, 1);
  });
});

test("avatar upload reports missing files and usage before sending", async () => {
  const dir = temp(), file = join(dir, "picture.jpg"); writeFileSync(file, png);
  writeFileSync(join(dir, "idle.png"), png);
  await withApi({}, async a => {
    for (const args of [[], [file], [dir, "--style", "unknown"]]) {
      const result = await a.run(["avatar", "upload", ...args]);
      assert.equal(result.code, 64); assert.equal(result.stderr, `rokku: ${uploadUsage}`);
    }
    const result = await a.run(["avatar", "upload", dir]);
    assert.equal(result.code, 64);
    assert.equal(result.stderr, `rokku: ${dir} needs base.png, idle.png, thinking.png, working.png, blocked.png and hello.png. Missing: base.png, thinking.png, working.png, blocked.png, hello.png.`);
    assert.equal(a.requests.length, 0);
  });
});

for (const [label, bytes] of [
  ["not PNG", Buffer.from("not a PNG")], ["colour type", fixturePng(288, 288, {colour: 2})],
  ["bit depth", fixturePng(288, 288, {depth: 16})], ["interlace", fixturePng(288, 288, {interlace: 1})],
  ["truncated", fixturePng().subarray(0, 40)],
]) test(`avatar upload rejects ${label}`, async () => {
  const file = join(temp(), "bad.png"); writeFileSync(file, bytes);
  await withApi({}, async a => {
    const result = await a.run(["avatar", "upload", file]);
    assert.equal(result.code, 64); assert.equal(result.stderr, `rokku: ${rgbaMessage(file)}`);
    assert.equal(a.requests.length, 0);
  });
});

test("avatar upload checks single-picture and strip dimensions", async () => {
  const {dir} = uploadFolder(), single = join(temp(), "portrait.png"); writeFileSync(single, fixturePng(287));
  await withApi({}, async a => {
    let result = await a.run(["avatar", "upload", single]);
    assert.equal(result.code, 64); assert.equal(result.stderr, `rokku: ${single} must be 288×288 to be used for every frame.`);
    for (const [state, frames] of Object.entries(uploadStates)) {
      const file = join(dir, `${state}.png`); writeFileSync(file, fixturePng());
      result = await a.run(["avatar", "upload", dir]);
      assert.equal(result.code, 64);
      assert.equal(result.stderr, `rokku: ${file} must be ${frames * 288}×288: ${frames} frames of 288×288 side by side.`);
      writeFileSync(file, fixturePng(frames * 288));
    }
    assert.equal(a.requests.length, 0);
  });
});

test("avatar upload checks every base corner before margins", async () => {
  const {dir} = uploadFolder(), file = join(temp(), "portrait.png");
  await withApi({}, async a => {
    for (const [x, y] of [[0, 0], [287, 0], [0, 287], [287, 287]]) {
      const pixels = Buffer.alloc(288 * 288 * 4); pixels[(y * 288 + x) * 4 + 3] = 1;
      const bytes = fixturePng(288, 288, {pixels});
      writeFileSync(join(dir, "base.png"), bytes); writeFileSync(file, bytes);
      for (const [input, name] of [[dir, "base.png"], [file, "portrait.png"]]) {
        const result = await a.run(["avatar", "upload", input]);
        assert.equal(result.code, 64); assert.equal(result.stderr, `rokku: ${cornerMessage(name)}`);
      }
    }
    assert.equal(a.requests.length, 0);
  });
});

test("avatar upload checks margins in base and each frame, in folder order", async () => {
  const {dir, files} = uploadFolder(), single = join(temp(), "portrait.png");
  await withApi({}, async a => {
    for (const [asset, frames] of [["base", 1], ...Object.entries(uploadStates)]) {
      for (const [x, y] of [[100, 7], [5, 100], [282, 287]]) {
        const frame = asset === "base" ? 1 : Math.min(3, frames), width = frames * 288;
        const pixels = Buffer.alloc(width * 288 * 4); pixels[(y * width + (frame - 1) * 288 + x) * 4 + 3] = 1;
        const file = join(dir, `${asset}.png`), bytes = fixturePng(width, 288, {pixels}); writeFileSync(file, bytes);
        const result = await a.run(["avatar", "upload", dir]);
        assert.equal(result.code, 64);
        assert.equal(result.stderr, `rokku: ${file}${asset === "base" ? "" : `, frame ${frame}`}: ${marginMessage}`);
        if (asset === "base") {
          writeFileSync(single, bytes);
          const picture = await a.run(["avatar", "upload", single]);
          assert.equal(picture.code, 64); assert.equal(picture.stderr, `rokku: ${single}: ${marginMessage}`);
        }
      }
      writeFileSync(join(dir, `${asset}.png`), files[asset]);
    }
    writeFileSync(join(dir, "thinking.png"), png); writeFileSync(join(dir, "hello.png"), png);
    const first = await a.run(["avatar", "upload", dir]);
    assert.equal(first.code, 64); assert.equal(first.stderr, `rokku: ${rgbaMessage(join(dir, "thinking.png"))}`);
    assert.equal(a.requests.length, 0);
  });
});

test("avatar upload limits combined PNG bytes before base64", async () => {
  const {dir, files} = uploadFolder(), total = Object.values(files).reduce((sum, bytes) => sum + bytes.length, 0);
  // Adding a chunk of this length makes the complete folder exactly 16 MiB.
  const padding = 16 * 2**20 - total - 12;
  writeFileSync(join(dir, "base.png"), fixturePng(288, 288, {padding}));
  await withApi({[UPLOAD]: () => uploaded}, async a => {
    success(await a.run(["avatar", "upload", dir]));
    writeFileSync(join(dir, "base.png"), fixturePng(288, 288, {padding: padding + 1}));
    const result = await a.run(["avatar", "upload", dir]);
    assert.equal(result.code, 64); assert.equal(result.stderr, `rokku: ${tooLargeMessage}`);
    const file = join(temp(), "large.png"); writeFileSync(file, fixturePng(288, 288, {padding: 16 * 2**20}));
    const single = await a.run(["avatar", "upload", file]);
    assert.equal(single.code, 64); assert.equal(single.stderr, `rokku: ${tooLargeMessage}`);
    assert.equal(a.requests.length, 1);
  });
});

for (const [reason, status, asset, message] of [
  ["avatar_states_incomplete", 422, undefined, "Rokku needs all five strips: idle, thinking, working, blocked and hello."],
  ["avatar_state_strip_invalid", 422, "thinking", "thinking.png must be an RGBA PNG strip of 288×288 frames: 1728×288 for idle, thinking, working and blocked, 1152×288 for hello."],
  ["avatar_base_not_transparent", 422, undefined, cornerMessage("base.png")],
  ["avatar_image_invalid", 422, "base", "Rokku couldn't read base.png as a PNG, or it has too many pixels."],
  ["avatar_image_invalid", 422, "hello", "Rokku couldn't read hello.png as a PNG, or it has too many pixels."],
  ["payload_too_large", 413, undefined, tooLargeMessage],
  ["payload_too_large", 422, undefined, tooLargeMessage],
  [undefined, 413, undefined, tooLargeMessage],
  ["avatar_task_running", 409, undefined, "Rokku is already working on an avatar. Wait for that one to finish, then try again."],
  ["idempotency_key_reused", 422, undefined, `POST /v1/agents/{agent_id}/avatar/uploads: Backend refusal {"reason":"idempotency_key_reused"}`],
  ["validation_failed", 200, undefined, `POST /v1/agents/{agent_id}/avatar/uploads: Backend refusal {"reason":"validation_failed"}`],
]) test(`avatar upload server error ${status} ${reason} ${asset ?? ""}`, async () => {
  const file = join(temp(), "portrait.png"); writeFileSync(file, fixturePng());
  await withApi({[UPLOAD]: () => {
    const response = error(reason, status); if (asset) response.body.error.details.asset = asset;
    return response;
  }}, async a => {
    const result = await a.run(["avatar", "upload", file]);
    assert.equal(result.code, 1);
    assert.equal(result.stderr, `rokku: ${message.replace("{agent_id}", a.last(UPLOAD).params.agent_id)}`);
    assert.equal(result.stdout, "");
  });
});

test("envelope adds HTTP status without changing messages or exit codes", async () => {
  for (const [status, exit] of [[413, 1], [422, 1], [409, 4], [503, 5]]) {
    await assert.rejects(envelope(new Response(JSON.stringify(error(undefined, status).body), {status}), "upload"), err => {
      assert.equal(err.status, status); assert.equal(err.exit, exit);
      assert.equal(err.message, "upload: Backend refusal {}"); return true;
    });
    await assert.rejects(envelope(new Response("too large", {status}), "upload"), err => {
      assert.equal(err.status, status); assert.equal(err.exit, status >= 500 ? 5 : 1);
      assert.equal(err.message, `upload: HTTP ${status} too large`); return true;
    });
  }
});

test("avatar help includes upload usage and complete instructions", async () => {
  await withApi({}, async a => {
    const result = await a.run(["help", "avatar"]); success(result);
    assert.ok(result.stdout.includes('| upload <folder | picture.png> [--name <name>] [--style illustration|pixel|grid] | wait'));
    assert.ok(result.stdout.endsWith(uploadHelp));
  });
});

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

async function withPreviewRecords(cards, fn, timeout = 1500) {
  const servers = [], reads = [], opened = [], cancelled = [];
  const sample = {value: {title: "Current"}, record_id: "record", sort_key: "sort"};
  try {
    for (const card of cards) {
      const server = createServer((request, response) => {
        response.setHeader("Content-Type", "application/json");
        const opening = request.url === "/";
        (opening ? opened : reads).push([card.id, request.url]);
        if (card.hang === (opening ? "open" : "records") || (!opening && card.hang === "body")) {
          if (card.hang === "body") response.write('{"records":[');
          response.on("close", () => cancelled.push(card.id));
          return;
        }
        const reply = () => {
          if (opening) {
            if (card.hang === "refresh") {
              response.statusCode = 401;
              return response.end(JSON.stringify({kind: "reauthorize"}));
            }
            response.setHeader("Set-Cookie", `session=${card.id}`);
            return response.end(JSON.stringify({csrf_token: "csrf", expires_at: new Date(Date.now() + 3600_000).toISOString()}));
          }
          assert.equal(request.headers.cookie, `session=${card.id}`);
          if (card.error) {
            response.statusCode = card.error;
            if (card.error === 503) response.setHeader("Retry-After", "30");
            return response.end(JSON.stringify({kind: "unavailable"}));
          }
          const collection = decodeURIComponent(request.url.split("/").at(-1));
          response.end(JSON.stringify({records: card.records?.[collection] ?? [sample], next: {id: "another-page"}}));
        };
        const delay = opening ? card.openDelay ?? card.delay : card.delay;
        if (delay) setTimeout(reply, delay); else reply();
      });
      servers.push(server);
      await new Promise(done => server.listen(0, "127.0.0.1", done));
      card.app_url = `http://127.0.0.1:${server.address().port}`;
    }
    const cardFor = r => cards.find(card => card.id === r.params.artifact_id);
    const preload = join(temp(), "preview-timing.mjs");
    writeFileSync(preload, `import {THEME_PREVIEW_RECORDS} from ${JSON.stringify(new URL("../lib/commands/themes.mjs", import.meta.url).href)}; THEME_PREVIEW_RECORDS.timeout = ${timeout};`);
    await withApi({
      [LAYOUT]: () => ({items: cards.filter(card => card.home !== false).map(card => ({artifact_id: card.id, shared: card.shared ?? false}))}),
      "GET /v1/agents/{agent_id}/artifacts": () => ({items: cards.filter(card => !card.shared).map(card => ({artifact_id: card.id, title: card.id, active_version: 2, latest_version: 3,
        app_url: card.static ? null : card.app_url})), next_cursor: null}),
      [RUNTIME]: () => ({artifact_version: 2}),
      "POST /v1/auth/refresh": () => new Promise(() => {}),
      [VERSION]: r => cardFor(r).hang === "manifest" ? new Promise(() => {}) :
        cardFor(r).hang === "api-refresh" ? error("unauthorized", 401, 2000) : {
        artifact_id: r.params.artifact_id, app_url: cardFor(r).versionAppUrl === null ? null : cardFor(r).app_url,
        manifest: {data_collections: (cardFor(r).collections ?? ["items"]).map(name => ({name}))}},
      [PREVIEW]: () => ({state: "rendered", render_id: "render", shots: [], notes: ["Backend note."]}),
    }, async a => {
      const run = args => a.run(["theme", "preview", ...args, "--out", temp()], undefined, {NODE_OPTIONS: `--import=${preload}`});
      await fn({...a, run, reads, opened, cancelled, sample});
    });
  } finally {
    for (const server of servers) { server.closeAllConnections(); server.close(); }
  }
}

for (const surfaces of [[], ["home"]]) test(`theme preview records: Home selection and sampling (${surfaces.length ? "explicit" : "default"})`, async () => {
  const rows = [{value: {}, deleted: true}, ...Array.from({length: 25}, (_, i) => ({value: {i}, record_id: `${i}`, sort_key: `${i}`, revision: 1}))];
  await withPreviewRecords([{id: "shared", shared: true}, {id: "own", versionAppUrl: null, collections: ["a", "b", "c"], records: {a: rows, b: rows, c: rows}},
    {id: "static", static: true}, {id: "empty-manifest", collections: []}, {id: "empty-data", records: {items: []}}], async a => {
    const result = await a.run(surfaces); success(result); assert.equal(result.stderr, "");
    const records = a.last(PREVIEW).body.records;
    assert.deepEqual(Object.keys(records), ["own"]);
    assert.deepEqual(Object.values(records.own).map(rows => rows.length), [7, 7, 6]);
    assert.deepEqual(records.own.a[0], {value: {i: 0}, record_id: "0", sort_key: "0"});
    assert.deepEqual(a.reads.filter(([id]) => id === "own").map(([, path]) => path).sort(), ["/api/records/a", "/api/records/b", "/api/records/c"]);
    assert.deepEqual(a.reads.filter(([id]) => id !== "own"), [["empty-data", "/api/records/items"]]);
    assert.ok(!a.requests.some(r => r.params.artifact_id === "shared"));
    assert.ok(!a.requests.some(r => r.params.artifact_id === "static" || r.route === RUNTIME));
    assert.ok(a.requests.filter(r => r.route === VERSION).every(r => r.params.version === "3"));
    assert.equal(a.requests.filter(r => r.route === "GET /v1/agents/{agent_id}/artifacts").length, 1);
    assert.ok(!a.requests.some(r => r.route.includes("/content")));
  });
});

test("theme preview records: creation is added and deduplicated", async () => {
  await withPreviewRecords([{id: "own"}, {id: "extra", home: false}], async a => {
    success(await a.run(["home", "--creation", "extra"]));
    assert.deepEqual(a.last(PREVIEW).body.records, {own: {items: [a.sample]}, extra: {items: [a.sample]}});
    assert.deepEqual(Object.keys(a.last(PREVIEW).body.records), ["extra", "own"]);
    assert.equal(a.requests.filter(r => r.route === "GET /v1/agents/{agent_id}/artifacts").length, 1);
    a.reads.length = 0;
    success(await a.run(["home", "--creation", "own"]));
    assert.deepEqual(a.last(PREVIEW).body.records, {own: {items: [a.sample]}});
    assert.deepEqual(a.reads, [["own", "/api/records/items"]]);
    for (const surfaces of [[], ["chat"]]) {
      a.requests.length = 0;
      success(await a.run([...surfaces, "--creation", "extra"]));
      assert.deepEqual(a.last(PREVIEW).body.records, {extra: {items: [a.sample]}});
      assert.ok(!a.requests.some(r => r.route === LAYOUT));
      assert.equal(a.requests.filter(r => r.route === "GET /v1/agents/{agent_id}/artifacts").length, 1);
    }
  });
});

test("theme preview records: all Home cards are read before the nine-creation cap", async () => {
  const ids = Array.from({length: 10}, (_, i) => `card-${i}`);
  await withPreviewRecords([{id: "shared", shared: true}, ...ids.map(id => ({id})), {id: "extra", home: false}], async a => {
    success(await a.run(["home", "--creation", "extra"]));
    assert.deepEqual(Object.keys(a.last(PREVIEW).body.records), ["extra", ...ids.slice(0, 8)]);
    assert.deepEqual(a.requests.filter(r => r.route === VERSION).map(r => r.params.artifact_id), ["extra", ...ids]);
    success(await a.run(["home", "--creation", ids.at(-1)]));
    assert.deepEqual(Object.keys(a.last(PREVIEW).body.records), [ids.at(-1), ...ids.slice(0, 8)]);
    success(await a.run(["home"]));
    assert.deepEqual(Object.keys(a.last(PREVIEW).body.records), ids.slice(0, 9));
  });
});

test("theme preview records: empty early cards do not exclude later Home records", async () => {
  await withPreviewRecords([...Array.from({length: 8}, (_, i) => ({id: `empty-${i}`, records: {items: []}})),
    {id: "ninth"}, {id: "tenth"}, {id: "extra", home: false}], async a => {
    success(await a.run(["home", "--creation", "extra"]));
    assert.deepEqual(Object.keys(a.last(PREVIEW).body.records), ["extra", "ninth", "tenth"]);
    assert.equal(a.requests.filter(r => r.route === VERSION).length, 11);
  });
});

test("theme preview records: five-second limit", async () => {
  const {THEME_PREVIEW_RECORDS} = await import("../lib/commands/themes.mjs");
  assert.equal(THEME_PREVIEW_RECORDS.timeout, 5000);
  assert.ok(!("homeLimit" in THEME_PREVIEW_RECORDS));
});

test("theme preview records: collections are read in parallel", async () => {
  await withPreviewRecords([{id: "parallel", delay: 160, openDelay: 0, collections: ["a", "b", "c"]}], async a => {
    const result = await a.run(["home"]); success(result); assert.equal(result.stderr, "");
    assert.deepEqual(a.last(PREVIEW).body.records, {parallel: {a: [a.sample], b: [a.sample], c: [a.sample]}});
  }, 400);
});

test("theme preview records: parallel reads cancel hung requests and skip errors", async () => {
  await withPreviewRecords([{id: "hung", hang: "records"}, {id: "error", error: 403}, {id: "retry", error: 503},
    {id: "opening", hang: "open"}, {id: "manifest", hang: "manifest"}, {id: "body", hang: "body"}, {id: "good"}], async a => {
    const started = Date.now(), result = await a.run(["home"]);
    success(result); assert.equal(result.stderr, "");
    assert.ok(Date.now() - started < 2000, "all creation deadlines run in parallel and stop pending I/O and retry waits");
    assert.deepEqual(a.last(PREVIEW).body.records, {good: {items: [a.sample]}});
    assert.deepEqual(a.cancelled.sort(), ["body", "hung", "opening"]);
    assert.equal(a.reads.filter(([id]) => id === "retry").length, 1);
    assert.match(result.stdout, /Backend note\./);
  }, 400);
});

for (const hang of ["refresh", "api-refresh"]) test(`theme preview records: deadline cancels ${hang}`, async () => {
  await withPreviewRecords([{id: "expired", hang}], async a => {
    const started = Date.now(), result = await a.run(["home"]);
    success(result); assert.equal(result.stderr, "");
    assert.ok(Date.now() - started < 2000);
    assert.ok(!("records" in a.last(PREVIEW).body));
    assert.equal(a.requests.filter(r => r.route === "POST /v1/auth/refresh").length, 1);
  }, 400);
});

test("theme preview records: one deadline covers session setup and all collections", async () => {
  await withPreviewRecords([{id: "slow", delay: 225, collections: ["a", "b"]}, {id: "good"}], async a => {
    const result = await a.run(["home"]); success(result); assert.equal(result.stderr, "");
    assert.deepEqual(a.last(PREVIEW).body.records, {good: {items: [a.sample]}});
  }, 400);
});

test("theme preview records: byte size limit and omission when nothing was read", async () => {
  const oversized = {items: [{value: {text: "界".repeat(24_000)}}]};
  assert.ok(JSON.stringify(oversized).length < 64 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > 64 * 1024);
  await withPreviewRecords([{id: "large", records: oversized}, {id: "good"}], async a => {
    success(await a.run(["home"]));
    assert.deepEqual(a.last(PREVIEW).body.records, {good: {items: [a.sample]}});
    success(await a.run(["--creation", "large"]));
    assert.ok(!("records" in a.last(PREVIEW).body));
  });
});

test("theme preview records: chat alone reads nothing", async () => {
  await withPreviewRecords([{id: "own"}], async a => {
    success(await a.run(["chat"]));
    assert.ok(!("records" in a.last(PREVIEW).body));
    assert.deepEqual(a.reads, []); assert.deepEqual(a.opened, []);
    assert.deepEqual(a.requests.map(r => r.route), [PREVIEW]);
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
