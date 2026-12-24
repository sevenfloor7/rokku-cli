// The daily update note: says so when npm has a newer version, caches the answer for a day, stays quiet
// against a local API, and never fails a command.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {existsSync, mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

process.env.ROKKU_CONFIG = join(mkdtempSync(join(tmpdir(), "rokku-update-")), "config.json");
delete process.env.ROKKU_API; delete process.env.ROKKU_UPDATE_CHECK;
const {UPDATE_CHECK, updateNote} = await import("../lib/update-check.mjs");

let asked = 0;
const server = createServer((request, response) => { asked++; response.end(JSON.stringify({version: "9.1.0"})); });
const port = await new Promise(done => server.listen(0, "127.0.0.1", () => done(server.address().port)));
UPDATE_CHECK.registry = `http://127.0.0.1:${port}/latest`;
let said = "";
const write = process.stderr.write;
process.stderr.write = text => { said += text; return true; };
try {
  const remote = {api: "https://api.example.com"};
  await updateNote(remote, "0.2.11", 1_000);
  assert.equal(said, "rokku: 9.1.0 is out (this is 0.2.11); update with: npm install -g rokku-cli\n");
  said = "";
  await updateNote(remote, "0.2.11", 2_000);
  assert.equal(asked, 1, "asked at most once a day"); assert.match(said, /9\.1\.0 is out/);
  said = "";
  await updateNote(remote, "9.1.0", 3_000); await updateNote(remote, "10.0.0", 4_000);
  assert.equal(said, "", "quiet when up to date");
  await updateNote({api: `http://127.0.0.1:${port}`}, "0.0.1", 5_000);
  assert.equal(said, "", "quiet against a local API");
  server.close();
  await updateNote(remote, "0.2.11", 1_000 + UPDATE_CHECK.everyMs + 1);
  assert.match(said, /^$/, "an unreachable registry is no error and says nothing");
  assert.ok(existsSync(join(process.env.ROKKU_CONFIG, "..", "update-check.json")));
} finally {
  process.stderr.write = write;
}
console.log("ok — update note once a day, quiet when current, local or offline");
