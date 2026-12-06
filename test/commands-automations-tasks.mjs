// Automation and Task commands send what the routes expect.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {CONVERSATION, fakeApi} from "./fake-api.mjs";

const NIGHTLY = {automation_id: randomUUID(), version: 5, enabled: true, trigger_summary: "Every day at 07:00", next_fire_at: null,
  definition: {name: "Nightly", trigger: {kind: "cron", cron: "0 7 * * *"}, action: {kind: "start_task"}}};
const TASK = {task_id: randomUUID(), title: "Summarize", state: "failed", version: 9, description: "d", updated_at: "2026-11-17T08:00:00Z",
  result: null, error: {summary: "model unavailable"}, actions: [{type: "retry_task"}]};
// a running Task too large for one response: the view is deferred and its JSON comes in fragments
const BIG = {task_id: randomUUID(), title: "Big report", state: "running", version: 2, description: "long", updated_at: "2026-11-17T08:00:00Z", actions: []};
const BIG_JSON = JSON.stringify(BIG);
const api = await fakeApi({
  "GET /v1/agents/{agent_id}/automations": () => ({items: [NIGHTLY], next_cursor: null}),
  "POST /v1/agents/{agent_id}/automations": r => ({...NIGHTLY, automation_id: randomUUID(), definition: r.body.definition}),
  "PATCH /v1/agents/{agent_id}/automations/{automation_id}": r => ({...NIGHTLY, definition: {...NIGHTLY.definition, ...r.body.patch}}),
  "DELETE /v1/agents/{agent_id}/automations/{automation_id}": () => null,
  "GET /v1/agents/{agent_id}/automations/{automation_id}/fires": r => r.query.cursor ? {items: [{state: "failed", failure_reason: "x", created_at: "2026-11-15T00:00:00Z"}], next_cursor: null}
    : {items: [{state: "completed", task_id: TASK.task_id, scheduled_for: "2026-11-16T23:00:00Z"}], next_cursor: "p2"},
  "GET /v1/agents/{agent_id}/tasks": () => ({items: [TASK], next_cursor: null}),
  "GET /v1/agents/{agent_id}/tasks/{task_id}": r => r.params.task_id === BIG.task_id ? {task_id: BIG.task_id, version: 2, content_cursor: "c1"} : TASK,
  "GET /v1/agents/{agent_id}/tasks/{task_id}/content": r => r.query.cursor === "c1" ? {fragment: BIG_JSON.slice(0, 20), next_cursor: "c2"} : {fragment: BIG_JSON.slice(20), next_cursor: null},
  "POST /v1/agents/{agent_id}/tasks/{task_id}/messages": () => ({}),
  "POST /v1/agents/{agent_id}/tasks/{task_id}/cancel": () => ({...TASK, state: "cancelled"}),
  "POST /v1/agents/{agent_id}/tasks/{task_id}/retry": () => ({task: {task_id: "t2"}, conversation_id: CONVERSATION, message_id: "m"}),
});
const {run, last} = api;

const definition = {schema_version: 2, name: "Weekly", trigger: {kind: "cron", cron: "0 9 * * 1"}, action: {kind: "start_task", title: "t", description: "d", instruction: "i"}};
assert.match((await run(["automation", "create"], JSON.stringify(definition))).stdout, /Created "Weekly"/);
assert.deepEqual(last("POST /v1/agents/{agent_id}/automations").body, {conversation_id: CONVERSATION, definition});
const recurring = {schema_version: 2, name: "Twice weekly", trigger: {kind: "rrule", rrule: "FREQ=WEEKLY;BYDAY=MO,WE",
  dtstart: "2026-12-07T08:00:00", timezone: "Asia/Shanghai"},
action: {kind: "start_task", title: "Review", description: "Weekly review", instruction: "Summarize", notify_every_run: true}};
assert.equal((await run(["automation", "create", "--json", JSON.stringify(recurring)])).code, 0);
assert.deepEqual(last("POST /v1/agents/{agent_id}/automations").body, {conversation_id: CONVERSATION, definition: recurring});
assert.match((await run(["help", "automation"])).stdout, /FREQ=WEEKLY;BYDAY=MO,WE/);
assert.equal((await run(["automation", "create", "--json", "[1]"])).code, 64);
assert.match((await run(["automation"])).stdout, /Nightly\s+yes\s+Every day at 07:00/);
await run(["automation", "off", "nightly"]);
assert.deepEqual(last("PATCH /v1/agents/{agent_id}/automations/{automation_id}").body, {expected_version: 5, patch: {enabled: false}});
await run(["automation", "edit", "Nightly", "--json", '{"name":"Nightly 2"}']);
assert.deepEqual(last("PATCH /v1/agents/{agent_id}/automations/{automation_id}").body.patch, {name: "Nightly 2"});
assert.equal((await run(["automation", "fires", "Nightly"])).stdout.split("\n").length, 3, "header + both pages");
assert.equal((await run(["automation", "delete", "Nightly"])).code, 64);
assert.equal(last("DELETE /v1/agents/{agent_id}/automations/{automation_id}"), undefined);
await run(["automation", "delete", "Nightly", "--yes"]);
assert.deepEqual(last("DELETE /v1/agents/{agent_id}/automations/{automation_id}").body, {expected_version: 5});
assert.equal((await run(["automation", "show", "Missing"])).code, 1);

assert.match((await run(["task", "list", "--state", "failed,waiting"])).stdout, /Summarize\s+failed/);
assert.equal(last("GET /v1/agents/{agent_id}/tasks").query.state, "failed,waiting");
assert.match((await run(["task", "show", TASK.task_id])).stdout, /Error: model unavailable/);
assert.match((await run(["task", "show", BIG.task_id])).stdout, /^Big report  \[running\]/, "a deferred task is read from its content cursor");
const finished = await run(["task", "message", TASK.task_id, "more"]);
assert.equal(finished.code, 1); assert.match(finished.stderr, /failed and takes no more messages/);
await run(["task", "message", BIG.task_id, "use", "the", "short", "version"]);
assert.deepEqual(last("POST /v1/agents/{agent_id}/tasks/{task_id}/messages").body, {instruction: "use the short version"});
const cancelled = (await run(["task", "cancel", TASK.task_id])).stdout;
assert.equal(cancelled, 'Summarize: cancelled. To do it again, run the command that started it again, or ask Rokku: rokku ask "…"');
assert.match((await run(["task", "retry", TASK.task_id])).stdout, /as task t2/);
assert.deepEqual(last("POST /v1/agents/{agent_id}/tasks/{task_id}/retry").body, {expected_version: 9});
const notFailed = await run(["task", "retry", BIG.task_id]);
assert.equal(notFailed.code, 1);
assert.equal(notFailed.stderr, 'rokku: Big report is running; only a failed task can be retried. To do it again, run the command that started it again, or ask Rokku: rokku ask "…"');
assert.equal((await run(["task", "show"])).code, 64);

// Waiting returns the same task detail as show, including artifact availability.
let waitReads = 0;
const waitApi = await fakeApi({
  "GET /v1/agents/{agent_id}/tasks/{task_id}": () => ++waitReads === 1
    ? {...TASK, state: "running", error: null}
    : {...TASK, state: "completed", error: null, result: {summary: "Done", artifacts: [{title: "Report", availability: "available"}]}, actions: []},
});
const waited = await waitApi.run(["task", "wait", TASK.task_id, "--timeout", "5"]);
assert.equal(waited.code, 0, waited.stderr);
assert.match(waited.stdout, /Result: Done/);
assert.match(waited.stdout, /Report.*available/);
waitApi.close();
const pendingApi = await fakeApi({
  "GET /v1/agents/{agent_id}/tasks/{task_id}": r => r.params.task_id === "waiting"
    ? {...TASK, state: "waiting", waiting_reason: "Choose a size in the app", error: null}
    : {...TASK, state: "running", error: null},
});
const waiting = await pendingApi.run(["task", "wait", "waiting", "--timeout", "0"]);
assert.equal(waiting.code, 2);
assert.equal(waiting.stdout, "Waiting for you: Choose a size in the app");
const timedOut = await pendingApi.run(["task", "wait", "running", "--timeout", "0"]);
assert.equal(timedOut.code, 2);
assert.match(timedOut.stdout, /Task is still running.*rokku task wait again/);
pendingApi.close();

const taskHelp = await run(["help", "task"]);
assert.match(taskHelp.stdout, /^rokku task\n/);
assert.match(taskHelp.stdout, /wait <id> \[--timeout S\]/);
assert.doesNotMatch(taskHelp.stdout, /rokku home/);
assert.equal((await run(["task", "--help"])).stdout, taskHelp.stdout);
assert.match((await run(["help", "unknown"])).stdout, /rokku home/);
assert.match((await run(["task", "--bogus"])).stderr, /Run: rokku help task/);

const invalidApi = await fakeApi({
  "GET /v1/agents/{agent_id}/tasks/{task_id}": () => ({status: 422, body: {code: 1000, data: null,
    error: {message: "Invalid input", details: {fields: [
      {location: "body.title", message: "required"},
      {location: "body.manifest.icon_symbol", message: "invalid symbol"},
    ]}}}}),
});
const invalid = await invalidApi.run(["task", "show", TASK.task_id]);
assert.equal(invalid.code, 1);
assert.match(invalid.stderr, /body.title: required\nbody.manifest.icon_symbol: invalid symbol/);
assert.match(invalid.stderr, /icon_symbol uses dots \(cloud.sun\).*Rokku.Icon uses hyphens \(cloud-sun\)/);
assert.doesNotMatch(invalid.stderr, /GET \/v1|"fields"/);
invalidApi.close();

api.close();
console.log("ok — automation and task commands");
