import assert from "node:assert/strict";
import {test, after} from "node:test";
import {randomUUID} from "node:crypto";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fakeApi, failure} from "./fake-api.mjs";

const ROUTE = "POST /v1/agents/{agent_id}/handoffs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUCCESS = "Rokku has your note and the account changes (handoff h1). It decides whether to tell the user anything; read any reply with rokku chat.";
const api = await fakeApi({[ROUTE]: () => ({handoff_id: "h1", conversation_id: randomUUID()})});
const run = (args, input, extra) => api.run(args, input, extra);
const sent = () => api.requests.filter(r => r.route === ROUTE);
const reset = () => api.requests.length = 0;

test("handoff reads positional, file and stdin text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rokku-handoff-"));
  const file = join(dir, "note.md");
  writeFileSync(file, "  saved a card  \n");
  for (const [args, input, expected] of [
    [["handoff", "  saved", "a card  "], "", "saved a card"],
    [["handoff", "--file", file], "", "saved a card"],
    [["handoff", "--file", "-"], "  updated theme \n", "updated theme"],
    [["handoff", "-"], "  added task \n", "added task"],
    [["handoff"], "  added data \n", "added data"],
  ]) {
    reset();
    const result = await run(args, input);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, SUCCESS);
    assert.equal(sent().length, 1);
    assert.deepEqual(Object.keys(sent()[0].body).sort(), ["client_request_id", "text"]);
    assert.equal(sent()[0].body.text, expected);
    assert.match(sent()[0].body.client_request_id, UUID);
  }
});

test("handoff validates code point length locally", async () => {
  for (const [args, input] of [[["handoff"], " \n"], [["handoff", "   "], ""]]) {
    reset();
    const result = await run(args, input);
    assert.equal(result.code, 64);
    assert.equal(result.stderr, 'rokku: Usage: rokku handoff "<what you did>" | --file note.md | -');
    assert.equal(sent().length, 0);
  }
  reset();
  const long = "😀".repeat(2001);
  const tooLong = await run(["handoff", long]);
  assert.equal(tooLong.code, 64);
  assert.equal(tooLong.stderr, "rokku: The note is 2001 characters; keep it to 2000. Rokku gets the list of changes on its own, so say only what you did and why.");
  assert.equal(sent().length, 0);
  const exact = await run(["handoff", "😀".repeat(2000)]);
  assert.equal(exact.code, 0, exact.stderr);
  assert.equal(sent().length, 1);
});

test("handoff retries 503 with one request ID and stops after three attempts", async () => {
  let attempts = 0;
  const retries = await fakeApi({[ROUTE]: () => ++attempts === 1 ? failure(503, 1000, "busy") : ({handoff_id: "h1", conversation_id: randomUUID()})});
  try {
    const result = await retries.run(["handoff", "done"], "", {NODE_ENV: "test", ROKKU_HANDOFF_RETRY_DELAYS: "0,0"});
    assert.equal(result.code, 0, result.stderr);
    assert.equal(retries.requests.length, 2);
    assert.deepEqual(retries.requests[0].body, retries.requests[1].body);
    assert.match(retries.requests[0].body.client_request_id, UUID);
  } finally { retries.close(); }
  const failed = await fakeApi({[ROUTE]: () => failure(503, 1000, "busy")});
  try {
    const result = await failed.run(["handoff", "done"], "", {NODE_ENV: "test", ROKKU_HANDOFF_RETRY_DELAYS: "0,0"});
    assert.equal(result.code, 5);
    assert.equal(failed.requests.length, 3);
    assert.ok(failed.requests.every(r => JSON.stringify(r.body) === JSON.stringify(failed.requests[0].body)));
  } finally { failed.close(); }
});

test("handoff retries a disconnected request", async () => {
  let attempts = 0;
  const server = await fakeApi({[ROUTE]: () => ++attempts === 1 ? {disconnect: true} : ({handoff_id: "h1", conversation_id: randomUUID()})});
  try {
    const result = await server.run(["handoff", "done"], "", {NODE_ENV: "test", ROKKU_HANDOFF_RETRY_DELAYS: "0,0"});
    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 2);
    assert.deepEqual(server.requests[0].body, server.requests[1].body);
  } finally { server.close(); }
});

test("handoff translates 409 and 429, and does not retry 400 or 422", async () => {
  for (const [status, message, code, expected] of [
    [409, "main conversation or Agent name unavailable", 4, "Rokku can't take a handoff until the user has named it in the Rokku App. Ask the user to open the App and finish naming Rokku, then run this again."],
    [429, "limited", 5, "Rokku has had 30 handoffs in the last hour. Wait a while, and hand off once a whole piece of work is done."],
    [400, "bad", 1, "POST"], [422, "bad", 1, "POST"],
  ]) {
    const server = await fakeApi({[ROUTE]: () => failure(status, 1000, message)});
    try {
      const result = await server.run(["handoff", "done"], "", {NODE_ENV: "test", ROKKU_HANDOFF_RETRY_DELAYS: "0,0"});
      assert.equal(result.code, code);
      assert.match(result.stderr, new RegExp(expected));
      assert.equal(server.requests.length, 1);
    } finally { server.close(); }
  }
});

test("handoff appears in help", async () => {
  const help = await run(["help", "handoff"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /when a whole piece of work is done, wake Rokku/);
  assert.match(help.stdout, /When you finish a whole piece of work on the user's Rokku account/);
  assert.match((await run(["help"])).stdout, /rokku handoff/);
});

after(() => api.close());
