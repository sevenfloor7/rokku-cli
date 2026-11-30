import assert from "node:assert/strict";
import {fakeApi, AGENT, CONVERSATION} from "./fake-api.mjs";
import {confirmationResult, getCard} from "../lib/cards.mjs";

const message = {message_id: "m-inline", message_seq: 1, role: "user", created_at: "2026-11-30T00:00:00Z",
  content: [{id: "first", type: "text", payload: {text: "First"}}]};
const metadata = {message_id: "m-ref", message_seq: 2, role: "assistant", created_at: "2026-11-30T00:01:00Z"};
const card = {interaction_id: "i-1", version: 1, kind: "confirmation_request", state: "pending", title: "Keep café?",
  request: {action: {kind: "artifact_trash"}}, result: null};
const cardJson = JSON.stringify(card), cardCut = cardJson.indexOf("é") + 1;
let wrongCount = false, wrongOffset = false;
const api = await fakeApi({
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages": () => ({agent_id: AGENT, conversation_id: CONVERSATION,
    messages: [{message}, {message_id: "m-ref", message_seq: 2}], next_before_message_seq: null}),
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages/{message_id}": () => ({agent_id: AGENT, conversation_id: CONVERSATION,
    delivery: {metadata, block_count: wrongCount ? 4 : 3}}),
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages/{message_id}/blocks": r => r.query.cursor
    ? {agent_id: AGENT, conversation_id: CONVERSATION, message_id: "m-ref", blocks: [{mode: "reference", block_index: 2, block_id: "art/1", type: "artifact_ref"}], next_cursor: null}
    : {agent_id: AGENT, conversation_id: CONVERSATION, message_id: "m-ref", blocks: [
      {block_index: 0, block: {id: "inline", type: "text", payload: {text: "Second"}}},
      {mode: "reference", block_index: 1, block_id: "text/1", type: "text"}], next_cursor: "page-2"},
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages/{message_id}/blocks/{block_id}/content": r => {
    const text = r.params.block_id === "text/1", content = text ? " complete" : JSON.stringify({id: "art/1", type: "artifact_ref", fallback_text: "Creation: Budget"});
    const cut = text ? 4 : 17;
    return {agent_id: AGENT, conversation_id: CONVERSATION, message_id: "m-ref", block_id: r.params.block_id,
      encoding: text ? "utf8_text" : "block_json", fragment: r.query.cursor ? content.slice(cut) : content.slice(0, cut), next_cursor: r.query.cursor ? null : "part-2"};
  },
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/interactions/{interaction_id}": () => ({interaction_id: "i-1", version: 1, content_cursor: "c1"}),
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/interactions/{interaction_id}/content": r => ({interaction_id: "i-1", version: 1,
    utf8_offset: r.query.cursor === "c1" ? 0 : Buffer.byteLength(cardJson.slice(0, cardCut)) + (wrongOffset ? 1 : 0),
    fragment: r.query.cursor === "c1" ? cardJson.slice(0, cardCut) : cardJson.slice(cardCut), next_cursor: r.query.cursor === "c1" ? "c2" : null}),
  "GET /v1/agents/{agent_id}/tasks": () => ({items: [{task_id: "t1", version: 1, content_cursor: "tc"}], next_cursor: null}),
  "GET /v1/agents/{agent_id}/tasks/{task_id}": () => ({task_id: "t1", version: 1, content_cursor: "tc"}),
  "GET /v1/agents/{agent_id}/tasks/{task_id}/content": () => ({fragment: JSON.stringify({task_id: "t1", title: "Full task", state: "running"}), next_cursor: null}),
  "GET /v1/provider-credentials": () => ({items: [{credential_id: "k1", label: "work", status: "active", endpoint: {kind: "catalog", provider_key: "openai"}}]}),
  "POST /v1/provider-models/query": r => ({items: [{model: r.body.cursor ? "second-model" : "first-model"}], next_cursor: r.body.cursor ? null : "models-2"}),
  "GET /v1/agents/{agent_id}/secrets": r => ({items: [{name: r.query.cursor ? "SECOND" : "FIRST", host: "example.com", updated_at: "2026-11-30T00:00:00Z"}], next_cursor: r.query.cursor ? null : "secrets-2"}),
  "GET /v1/agents/{agent_id}/artifacts": () => ({items: [], next_cursor: null}),
});

const chat = await api.run(["chat"]);
assert.equal(chat.code, 0, chat.stderr);
assert.match(chat.stdout, /First[\s\S]*Second\n complete\nCreation: Budget/);
assert.equal(api.requests.filter(r => r.route.includes("/messages") && r.route.startsWith("GET")).every(r => r.headers["x-rokku-chat-protocol"] === "7"), true);
assert.equal(api.requests.find(r => r.route.endsWith("/{block_id}/content") && r.params.block_id === "art/1")?.params.block_id, "art/1");
wrongCount = true;
const incomplete = await api.run(["chat"]);
assert.equal(incomplete.code, 1); assert.match(incomplete.stderr, /Rokku's response did not arrive complete; try again/);
const config = {agent_id: AGENT, conversation_id: CONVERSATION, access_token: "a", access_expires_at: new Date(Date.now() + 86400_000).toISOString(), api: api.env.ROKKU_API};
assert.deepEqual(await getCard(config, "i-1"), card);
wrongOffset = true;
await assert.rejects(getCard(config, "i-1"), /Rokku's response did not arrive complete; try again/);
wrongOffset = false;
assert.equal(confirmationResult({kind: "artifact_trash", state: "failed", reason: "artifact_unavailable"}),
  "Confirmed, but it didn't go through: the creation is no longer available.");
assert.equal(process.exitCode, 1);
process.exitCode = 0;
assert.equal(confirmationResult({kind: "artifact_trash", state: "succeeded"}), "Confirmed.");
assert.equal(process.exitCode, 0);
assert.match((await api.run(["task", "list"])).stdout, /Full task/);
assert.match((await api.run(["task", "list", "--raw"])).stdout, /Full task/);
const models = await api.run(["key", "models", "work", "--raw"]);
assert.equal(models.code, 0, models.stderr);
assert.deepEqual(JSON.parse(models.stdout).items.map(x => x.model), ["first-model", "second-model"]);
const secrets = await api.run(["secret", "list"]);
assert.equal(secrets.code, 0, secrets.stderr); assert.match(secrets.stdout, /FIRST[\s\S]*SECOND/);
api.close();
console.log("ok — deferred chat, card, task and paged lists");
