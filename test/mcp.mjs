// rokku mcp speaks MCP over stdio: lists a tool per command and runs them; secrets never come from the model.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {spawn} from "node:child_process";
import {join, resolve} from "node:path";
import {fakeApi} from "./fake-api.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const api = await fakeApi({
  "POST /v1/agents/{agent_id}/artifacts:check": () => ({errors: [], warnings: [], render: {render_id: "one", status: "pending"}}),
  "GET /v1/agents/{agent_id}/artifact-check-renders/{render_id}": () => ({status: "rendered", shots: [{surface: "home_small", sha256: createHash("sha256").update(png).digest("hex")}], notes: []}),
  "GET /v1/agents/{agent_id}/artifact-check-renders/{render_id}/shots/{surface}": () => ({raw: png, contentType: "image/png"}),
  "GET /v1/agents/{agent_id}/artifacts": () => ({items: [{artifact_id: "a1", title: "Ping", latest_version: 2, app_url: null}], next_cursor: null}),
  "GET /v1/agents/{agent_id}/secrets": () => ({items: []}),
  "DELETE /v1/agents/{agent_id}/secrets/{name}": () => null,
});
const server = spawn(process.execPath, [resolve(import.meta.dirname, "../bin/rokku.mjs"), "mcp"], {env: api.env});
const replies = new Map();
let buffer = "";
server.stdout.on("data", chunk => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
    const message = JSON.parse(buffer.slice(0, end));
    replies.get(message.id)?.(message);
  }
});
let next = 0;
const call = (method, params) => new Promise(done => {
  const id = ++next;
  replies.set(id, done);
  server.stdin.write(JSON.stringify({jsonrpc: "2.0", id, method, params}) + "\n");
});

const init = await call("initialize", {protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {name: "test", version: "1"}});
assert.equal(init.result.serverInfo.name, "rokku");
server.stdin.write(JSON.stringify({jsonrpc: "2.0", method: "notifications/initialized"}) + "\n");
const {tools} = (await call("tools/list")).result;
assert.ok(tools.some(tool => tool.name === "rokku_ask") && tools.some(tool => tool.name === "rokku_trash"));
assert.ok(tools.some(t => t.name === "rokku_avatar") && tools.some(t => t.name === "rokku_share"));
assert.ok(!tools.some(t => ["rokku_link", "rokku_shared"].includes(t.name)));
assert.equal(tools.find(t => t.name === "rokku_handoff")?.description, "When a whole piece of work on the user's account is done, wake Rokku with a sentence or two on what you did and why (at most 2000 characters). Rokku gets the list of account changes on its own, so don't list them, and hand off once, not after each change. Other tools only record changes. Use this, not rokku_ask, to tell Rokku what you changed. Args: <text>, or the text in stdin.");
assert.match(tools.find(t => t.name === "rokku_automation")?.description ?? "", /kind: at\|cron\|rrule\|interval/);
assert.ok(!tools.some(tool => /login|api|mcp/.test(tool.name)), "login, raw api and mcp are not tools");
assert.equal(tools.find(t => t.name === "rokku_card_guide")?.description, "Write what the Rokku agent reads before it makes a Home card into <dir>/.rokku/card-guide/: how a card should look, the card contract, every component with its props, and the user's current theme. Read the files before writing Card.tsx. Args: <dir>.");
assert.equal(tools.find(t => t.name === "rokku_guide")?.description, "Write what the Rokku agent reads before it makes a Creation into <dir>/.rokku/guide/: the guide topics, an example page and Worker, and the platform's data-client.js and records-worker.mjs. Args: [<dir>].");
assert.match(tools.find(t => t.name === "rokku_task")?.description ?? "", /wait <id> \[--timeout S\]/);
assert.match(tools.find(t => t.name === "rokku_theme")?.description ?? "", /save \[<name>\].*set .*\[--name <name>\].*--file f \[--name <name>\].*generate .*\[--name <name>\]/);
assert.match(tools.find(t => t.name === "rokku_ask")?.description ?? "", /Args: <text> \[--timeout S\] \[--image <file>\]\.\.\./);
assert.ok(tools.find(t => t.name === "rokku_ask")?.description.endsWith("--image sends a picture with the message."));
assert.equal(tools.find(t => t.name === "rokku_check").description, "Run the publication checks on local source without publishing, and render it with the user's theme (page first screen and full length, small and large Home card, only the parts the Creation has); the renders come back as images. Args: <creation> <dir> --note <what changed>, or --new <dir> [--title T] before create; [--records <file>] example records, [--no-render].");
assert.equal(tools.find(t => t.name === "rokku_theme").description, "See or change the user's theme. Args: preview [home] [chat] [--creation <c>] [<key>=<value>... | --file f] [--out <dir>] | show [--tokens] | values [<kind>...] | list | save [<name>] | apply <saved theme | dot> | undo | reset | delete <theme> | set <key>=<value>... [--reset k1,k2] [--name <name>] | --file f [--name <name>] | generate --accent #RRGGBB --neutral pure|warm|cool|tinted [--tinted-background] [--contrast high] [--name <name>] | image list | image add <file> [--label L] | image generate <prompt> --kind subject|background [--label L] [--aspect-ratio R] [--colors #RRGGBB,...] | image remove <id>. Before set, read values with the kinds you will change. image generate uses the user's Rokku credits. No theme key changes Rokku's avatar; use avatar for that.");
const draft = mkdtempSync(join(tmpdir(), "rokku-mcp-render-"));
writeFileSync(join(draft, "manifest.json"), JSON.stringify({assets: ["index.html"]}));
writeFileSync(join(draft, "index.html"), "<p>hello</p>");
const checked = (await call("tools/call", {name: "rokku_check", arguments: {args: ["--new", draft]}})).result;
assert.equal(checked.isError, false);
assert.equal(checked.content[0].type, "text");
assert.match(checked.content[0].text, /Rendered with the user's current theme/);
assert.deepEqual(checked.content.slice(1), [{type: "image", data: png.toString("base64"), mimeType: "image/png"}]);
const skipped = (await call("tools/call", {name: "rokku_check", arguments: {args: ["--new", draft, "--no-render"]}})).result;
assert.equal(skipped.isError, false);
assert.equal(skipped.content.length, 1, "old PNGs are not returned for a check that skips rendering");
const listed = (await call("tools/call", {name: "rokku_creations", arguments: {args: []}})).result;
assert.equal(listed.isError, false); assert.match(listed.content[0].text, /Ping/);
const secret = (await call("tools/call", {name: "rokku_secret", arguments: {args: ["set", "X_KEY", "--host", "a.example", "--sandbox"], stdin: "sk-from-model"}})).result;
assert.equal(secret.isError, true); assert.match(secret.content[0].text, /typed by the user/);
assert.ok(!api.requests.some(r => r.route.startsWith("PUT")), "nothing was set");
assert.ok(tools.every(tool => tool.inputSchema.properties.yes), "every tool takes yes");
const refused = (await call("tools/call", {name: "rokku_secret", arguments: {args: ["delete", "OLD_KEY"]}})).result;
assert.equal(refused.isError, true); assert.match(refused.content[0].text, /pass --yes/);
const deleted = (await call("tools/call", {name: "rokku_secret", arguments: {args: ["delete", "OLD_KEY"], yes: true}})).result;
assert.equal(deleted.isError, false, deleted.content[0].text);
assert.equal(api.requests.at(-1).route, "DELETE /v1/agents/{agent_id}/secrets/{name}");
assert.equal((await call("tools/call", {name: "rokku_nope", arguments: {}})).error.code, -32602);
assert.equal((await call("nope")).error.code, -32601);

server.stdin.end(); api.close();
console.log("ok — rokku mcp lists and runs the commands, and refuses secrets from the model");
