// rokku ask subscribes, waits for replay to finish, sends, streams the reply and ends with its run.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createServer} from "node:http";
import {mkdtempSync, writeFileSync, truncateSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {AGENT, CONVERSATION, fakeApi} from "./fake-api.mjs";

let sent, resolveSent;
const sentPromise = new Promise(done => { resolveSent = done; });
const common = {agent_id: AGENT, conversation_id: CONVERSATION};
const deferredCard = JSON.stringify({interaction_id: "i-7", kind: "choice_request", state: "pending", version: 1, request: {question: "?", options: []}});
let scenario = "reply", phoneAnswered = false, opened = 0, infos = 0, refreshed = 0;
let failureAction = "retry_later";
const uploadSteps = [], attachmentIds = [];
const upload = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  uploadSteps.push(["put", request.url, Buffer.concat(chunks)]);
  response.writeHead(200).end();
});
await new Promise(done => upload.listen(0, "127.0.0.1", done));
const api = await fakeApi({
  "POST /v1/agents/{agent_id}/attachments": r => {
    const attachment_id = randomUUID();
    attachmentIds.push(attachment_id);
    uploadSteps.push(["create", attachment_id]);
    return {attachment: {attachment_id, state: "uploading"}, upload_session: {state: "available", grants: [
      {method: "PUT", url: `http://127.0.0.1:${upload.address().port}/${attachment_id}`, offset_bytes: 0,
        size_bytes: r.body.size_bytes, headers: []}], next_cursor: null}};
  },
  "POST /v1/agents/{agent_id}/attachments/{attachment_id}/upload-session": () => ({upload_session: {state: "empty"}}),
  "POST /v1/agents/{agent_id}/attachments/{attachment_id}/complete": r => {
    uploadSteps.push(["complete", r.params.attachment_id]);
    return {attachment_id: r.params.attachment_id, accepted: true};
  },
  "GET /v1/agents/{agent_id}/attachments/{attachment_id}": r => {
    uploadSteps.push(["ready", r.params.attachment_id]);
    return {attachment_id: r.params.attachment_id, state: "ready"};
  },
  "GET /v1/user/info": () => ({email: "x@example.com", agents: [{agent_id: AGENT, main_conversation_id: CONVERSATION, initial_stream_cursor: ++infos > 1 && scenario.startsWith("resync") ? "c-new" : "c-10",
    foreground_run: scenario === "resync-running" && infos > 1 ? {run_id: "r1", state: "running", trigger: "user_message"} : scenario === "busy" ? {run_id: "r0", state: "running", trigger: "user_message"} : null}]}),
  "POST /v1/auth/refresh": () => { refreshed++; return {access_token: "fresh", refresh_token: "r-new", access_expires_at: new Date(Date.now() + 86400_000).toISOString()}; },
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages": r => {
    assert.equal(r.query.after_message_seq, "41");
    assert.equal(r.headers["x-rokku-chat-protocol"], "7");
    return {messages: [{message: {message_id: "recovered", message_seq: 42, role: "assistant", run_id: "r1",
      content: [{type: "text", payload: {text: "Recovered."}}]}}], next_after_message_seq: null};
  },
  "POST /v1/agents/{agent_id}/conversations/{conversation_id}/messages": r => { sent = r; resolveSent(); return {...common, message_id: "u1", message_seq: 41, status: "accepted"}; },
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages/{message_id}": r => scenario === "failed-action" && r.params.message_id === "u1"
    ? {...common, delivery: {message: {message_id: "u1", message_seq: 41, role: "user", content: [],
      processing_error: {summary: "Unavailable", next_action: failureAction}}}}
    : ({...common, delivery: {message: {message_id: r.params.message_id, message_seq: 44, role: "assistant",
    content: [{id: "c", type: "interaction_ref", payload: {interaction_id: "i-7"}, fallback_text: "Allow Notion to edit pages?"}]}}}),
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/interactions/{interaction_id}": r => r.params.interaction_id === "i-image" ? {interaction_id: "i-image", kind: "choice_request", state: "pending", request: {display: "image_row", options: []}}
    : r.params.interaction_id === "i-phone"
    ? {interaction_id: "i-phone", kind: "permission_request", state: phoneAnswered ? "resolved" : "pending", version: 1}
    : {interaction_id: r.params.interaction_id, version: 1, content_cursor: "card-1"},
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/interactions/{interaction_id}/content": r => ({interaction_id: "i-7", version: 1,
    utf8_offset: r.query.cursor === "card-1" ? 0 : Buffer.byteLength(deferredCard.slice(0, 19)),
    fragment: r.query.cursor === "card-1" ? deferredCard.slice(0, 19) : deferredCard.slice(19), next_cursor: r.query.cursor === "card-1" ? "card-2" : null}),
  "GET /v1/agents/{agent_id}/conversations/{conversation_id}/stream": r => scenario === "token-401" && opened++ === 0
    ? {status: 401, body: {code: 2000, data: null, error: {message: "expired"}}} : ({stream: async (frame, end) => {
    if (scenario.startsWith("resync") && opened++) {
      assert.equal(r.query.after_cursor, "c-new");
      frame({kind: "message.created", ...common, delivery: {message: {message_id: "after", message_seq: 43, role: "assistant", run_id: "r1",
        content: [{type: "text", payload: {text: "After."}}]}}});
      frame({kind: "run.status_changed", run_id: "r1", state: "completed", trigger: "user_message"});
      return end();
    }
    if (scenario === "drop" && opened++) {
      // the reopened stream resumes after the last durable event; the phone answer and the reply follow
      assert.equal(r.query.after_cursor, "c-52", "a reconnect resumes after the last event it saw");
      frame({kind: "run.status_changed", run_id: "r6", state: "running", trigger: "user_action", cursor: "c-53"});
      frame({kind: "message.created", ...common, cursor: "c-54", delivery: {message: {message_id: "q2", message_seq: 51, role: "assistant", content: [{type: "text", payload: {text: "Added."}}]}}});
      frame({kind: "run.status_changed", run_id: "r6", state: "completed", trigger: "user_action", cursor: "c-55"});
      return end();
    }
    assert.equal(r.query.after_cursor, "c-10", "subscribes from the position user/info gave");
    // replay of an older reply must not print
    frame({kind: "message.created", ...common, delivery: {message: {message_id: "old", message_seq: 40, role: "assistant", content: [{type: "text", payload: {text: "OLD"}}]}}});
    frame({kind: "stream.caught_up"});
    await sentPromise;
    if (scenario.startsWith("resync")) { frame({kind: "resync.required", ...common}); return end(); }
    if (scenario === "upgrade") { frame({kind: "protocol.upgrade_required", ...common}); return end(); }
    if (scenario === "isolation") {
      frame({kind: "run.status_changed", run_id: "r1", state: "running", trigger: "user_message"});
      frame({kind: "assistant.text_delta", run_id: "other", message_id: "foreign", revision: 1, text_delta: "FOREIGN DELTA"});
      frame({kind: "assistant.block_ready", run_id: "other", message_id: "foreign", revision: 1,
        block: {id: "foreign-card", type: "artifact_ref", fallback_text: "FOREIGN CARD"}});
      frame({kind: "message.created", delivery: {message: {message_id: "foreign", message_seq: 42, role: "assistant", run_id: "other", content: [{type: "text", payload: {text: "FOREIGN MESSAGE"}}]}}});
      frame({kind: "message.created", delivery: {message: {message_id: "mine", message_seq: 43, role: "assistant", run_id: "r1", content: [{type: "text", payload: {text: "Mine."}}]}}});
      frame({kind: "run.status_changed", run_id: "r1", state: "completed", trigger: "user_message"});
      return end();
    }
    if (scenario === "cards") {
      frame({kind: "run.status_changed", run_id: "r1", state: "running", trigger: "user_message"});
      frame({kind: "assistant.block_ready", run_id: "r1", message_id: "one", revision: 1,
        block: {id: "card", type: "artifact_ref", fallback_text: "First"}});
      for (const [message_id, label] of [["one", "First"], ["two", "Second"]])
        frame({kind: "message.created", delivery: {message: {message_id, message_seq: message_id === "one" ? 42 : 43, role: "assistant", content: [{id: "card", type: "artifact_ref", fallback_text: label}]}}});
      frame({kind: "run.status_changed", run_id: "r1", state: "completed", trigger: "user_message"});
      return end();
    }
    if (scenario === "image-row") {
      frame({kind: "run.status_changed", run_id: "r1", state: "running", trigger: "user_message"});
      frame({kind: "message.created", delivery: {message: {message_id: "image", message_seq: 42, role: "assistant", content: [{id: "card", type: "interaction_ref", fallback_text: "Choose image", payload: {interaction_id: "i-image"}}]}}});
      frame({kind: "run.status_changed", run_id: "r1", state: "completed", trigger: "user_message"});
      return end();
    }
    if (scenario === "phone") {
      frame({kind: "run.status_changed", run_id: "r7", state: "running", trigger: "user_message"});
      frame({kind: "message.created", ...common, delivery: {message: {message_id: "p1", message_seq: 48, role: "assistant",
        content: [{type: "text", payload: {text: "I'll add it."}}, {id: "c", type: "interaction_ref", payload: {interaction_id: "i-phone"}, fallback_text: "Allow Calendar access"}]}}});
      frame({kind: "run.status_changed", run_id: "r7", state: "completed", trigger: "user_message"});
      await new Promise(done => setTimeout(done, 300));
      phoneAnswered = true;
      frame({kind: "interaction.updated", ...common, interaction_id: "i-phone", version: 2});
      frame({kind: "run.status_changed", run_id: "r8", state: "running", trigger: "user_action"});
      frame({kind: "message.created", ...common, delivery: {message: {message_id: "p2", message_seq: 49, role: "assistant", content: [{type: "text", payload: {text: "Added to your calendar."}}]}}});
      frame({kind: "run.status_changed", run_id: "r8", state: "completed", trigger: "user_action"});
      return;
    }
    if (scenario === "busy") {
      // the run for an earlier message ends first; ours (with a null trigger) ends after replying
      frame({kind: "run.status_changed", run_id: "r0", state: "completed", trigger: "user_message"});
      frame({kind: "run.status_changed", run_id: "r3", state: "running", trigger: null});
      frame({kind: "message.created", ...common, delivery: {message: {message_id: "d1", message_seq: 46, role: "assistant", content: [{type: "text", payload: {text: "Mine."}}]}}});
      frame({kind: "run.status_changed", run_id: "r3", state: "completed", trigger: null});
      return;
    }
    if (scenario === "followups") {
      frame({kind: "run.status_changed", run_id: "r10", state: "running", trigger: "user_message"});
      frame({kind: "run.activity_changed", run_id: "other", revision: 1, activity: "memory"});
      for (const [i, activity] of ["memory", "web", "files", "connector", "device", "artifact", "task_start", "schedule", "settings", "working"].entries())
        frame({kind: "run.activity_changed", run_id: "r10", revision: i + 1, activity});
      frame({kind: "run.activity_changed", run_id: "r10", revision: 2, activity: "web"});
      frame({kind: "run.activity_changed", run_id: "r10", revision: 11, activity: "unknown"});
      frame({kind: "message.created", delivery: {message: {message_id: "follow", message_seq: 42, role: "assistant", run_id: "r10",
        content: [{type: "text", payload: {text: "I started the report."}},
          {id: "task", type: "task_ref", fallback_text: "Task: Report", payload: {task_id: "task-42"}}], link_previews: []}}});
      frame({kind: "message.link_previews", message_id: "follow", link_previews: [
        {status: "ok", title: "Example", domain: "example.com", url: "https://example.com/x"},
        {status: "domain_only", title: "Hidden", domain: "bad.test", url: "https://bad.test"}]});
      frame({kind: "run.status_changed", run_id: "r10", state: "completed", trigger: "user_message"});
      return;
    }
    if (scenario === "failed-action") {
      frame({kind: "run.status_changed", run_id: "r11", state: "running", trigger: "user_message"});
      frame({kind: "message.created", delivery: {message: {message_id: "failed", message_seq: 42, role: "assistant", run_id: "r11",
        content: []}}});
      frame({kind: "run.status_changed", run_id: "r11", state: "failed", trigger: "user_message"});
      return;
    }
    if (scenario === "restart") {
      frame({kind: "run.status_changed", run_id: "r2", state: "running", trigger: "user_message"});
      frame({kind: "assistant.text_delta", message_id: "b1", revision: 1, sequence: 1, block_id: "t", text_delta: "Two changes. "});
      frame({kind: "assistant.text_delta", message_id: "b1", revision: 2, sequence: 1, block_id: "t", text_delta: "Two changes. "});
      frame({kind: "assistant.text_delta", message_id: "b1", revision: 2, sequence: 2, block_id: "t", text_delta: "Both on Ping."});
      frame({kind: "message.created", ...common, delivery: {message: {message_id: "b1", message_seq: 45, role: "assistant", content: [{type: "text", payload: {text: "Two changes. Both on Ping."}}]}}});
      frame({kind: "run.status_changed", run_id: "r2", state: "completed", trigger: "user_message"});
      return;
    }
    if (scenario === "split") {
      // the Host splits the streamed reply into messages with new ids and different blank lines
      frame({kind: "run.status_changed", run_id: "r5", state: "running", trigger: "user_message"});
      for (const delta of ["Three creations.\n\n", "Everything was today:\n\n- A\n- B", "\n\nWant me to check?"])
        frame({kind: "assistant.text_delta", message_id: "s0", revision: 1, sequence: 1, block_id: "t", text_delta: delta});
      for (const [id, seq, text] of [["s1", 50, "Three creations."], ["s2", 51, "Everything was today:\n- A\n- B"], ["s3", 52, "Want me to check?"]])
        frame({kind: "message.created", ...common, delivery: {message: {message_id: id, message_seq: seq, role: "assistant", content: [{type: "text", payload: {text}}]}}});
      frame({kind: "run.status_changed", run_id: "r5", state: "completed", trigger: "user_message"});
      return;
    }
    if (scenario === "drop") {
      frame({kind: "run.status_changed", run_id: "r7", state: "running", trigger: "user_message", cursor: "c-50"});
      frame({kind: "message.created", ...common, cursor: "c-51", delivery: {message: {message_id: "q1", message_seq: 50, role: "assistant",
        content: [{id: "c", type: "interaction_ref", payload: {interaction_id: "i-phone"}, fallback_text: "Allow Calendar access"}]}}});
      frame({kind: "run.status_changed", run_id: "r7", state: "completed", trigger: "user_message", cursor: "c-52"});
      // the connection drops while the card waits for its answer
      return end();
    }
    if (scenario === "silent") {
      frame({kind: "run.status_changed", run_id: "r9", state: "running", trigger: "user_message"});
      frame({kind: "run.status_changed", run_id: "r9", state: "completed", trigger: "user_message"});
      return;
    }
    frame({kind: "run.status_changed", run_id: "bg", state: "running", trigger: "automation"});
    frame({kind: "run.status_changed", run_id: "r1", state: "running", trigger: "user_message"});
    frame({kind: "assistant.block_started", message_id: "a1", revision: 1, sequence: 1, block_id: "t", block_index: 0});
    frame({kind: "assistant.text_delta", message_id: "a1", revision: 1, sequence: 2, block_id: "t", text_delta: "Hello "});
    frame({kind: "assistant.text_delta", message_id: "a1", revision: 1, sequence: 3, block_id: "t", text_delta: "there."});
    frame({kind: "assistant.stream_ended", message_id: "a1", revision: 1, sequence: 4, reason: "committed"});
    frame({kind: "message.created", ...common, delivery: {message: {message_id: "a1", message_seq: 42, role: "assistant", content: [{type: "text", payload: {text: "Hello there."}}]}}});
    frame({kind: "message.created", ...common, delivery: {message: {message_id: "a2", message_seq: 43, role: "assistant",
      content: [{type: "text", payload: {text: "Made it."}}, {type: "artifact_ref", fallback_text: "Creation: Budget"}]}}});
    frame({kind: "message.created", ...common, delivery: {message_id: "a3", message_seq: 44}});
    frame({kind: "run.status_changed", run_id: "bg", state: "completed", trigger: "automation"});
    frame({kind: "run.status_changed", run_id: "r1", state: "completed", trigger: "user_message"});
    // the card was shown, so the reply goes on in the run its answer starts
    frame({kind: "run.status_changed", run_id: "r4", state: "running", trigger: "user_action"});
    frame({kind: "message.created", ...common, delivery: {message: {message_id: "a4", message_seq: 47, role: "assistant", content: [{type: "text", payload: {text: "Thanks, done."}}]}}});
    frame({kind: "run.status_changed", run_id: "r4", state: "completed", trigger: "user_action"});
    end();
  }}),
});

const result = await api.run(["ask", "--", "make", "--me", "a budget"]);
assert.equal(result.code, 0, result.stderr);
assert.equal(sent.body.content[0].payload.text, "make --me a budget");
assert.equal(sent.headers["x-rokku-chat-protocol"], "7");
assert.ok(!result.stdout.includes("OLD"), "replayed messages are not printed");
assert.equal(result.stdout.match(/Hello there\./g).length, 1, "streamed text is printed once");
assert.match(result.stdout, /Made it\.\n\[Creation: Budget\]/);
assert.match(result.stdout, /Thanks, done\.$/, "the reply after a card is waited for");
assert.match(result.stdout, /\[Allow Notion to edit pages\?: the user answers with `rokku answer i-7` in a terminal/, "a reference delivery is fetched; cards say how to answer");
assert.ok(!result.stdout.includes("undefined"), "deferred cards show their actual state");
const refused = await api.run(["answer", "i-7"]);
assert.equal(refused.code, 64); assert.match(refused.stderr, /answered by you, in a terminal/);

scenario = "restart";
const restarted = await api.run(["ask", "what changed?"]);
assert.equal(restarted.stdout, "Two changes. Both on Ping.", "a restarted revision is not printed twice");

scenario = "split";
const split = await api.run(["ask", "which creations?"]);
assert.equal(split.code, 0, split.stderr);
assert.equal(split.stdout, "Three creations.\n\nEverything was today:\n\n- A\n- B\n\nWant me to check?", "a reply split into messages after streaming prints once");

scenario = "followups";
const followups = await api.run(["ask", "make a report"]);
assert.equal(followups.code, 0, followups.stderr);
assert.match(followups.stdout, /I started the report\.\n\[Task: Report\]\nFollow this task with: rokku task wait task-42/);
assert.match(followups.stdout, /↳ Example — example.com https:\/\/example.com\/x/);
assert.doesNotMatch(followups.stdout, /Hidden|Rokku is/);
for (const phrase of ["checking its memory", "searching the web", "reading files", "using a connected service", "using your phone",
  "working on a Creation", "starting a task", "setting up a schedule", "changing settings", "working"])
  assert.match(followups.stderr, new RegExp(`rokku: Rokku is ${phrase}…`));
assert.equal(followups.stderr.match(/rokku: Rokku is searching the web…/g)?.length, 1);
assert.doesNotMatch(followups.stderr, /unknown/);

scenario = "failed-action";
const failedAction = await api.run(["ask", "retry me"]);
assert.equal(failedAction.code, 1);
assert.match(failedAction.stderr, /rokku: the reply failed\. Try again in a little while\./);
failureAction = "none";
assert.match((await api.run(["ask", "retry me"])).stderr, /rokku: the reply failed$/);
failureAction = "mystery";
assert.match((await api.run(["ask", "retry me"])).stderr, /rokku: the reply failed$/);
for (const [action, phrase] of Object.entries({
  reconnect_key: "Your model Key needs reconnecting: rokku key list",
  top_up_provider: "Top up your model provider's balance, then try again.",
  switch_model: "Switch to another model: rokku model", retry: "Try again.",
  shorten_request: "Shorten the message and try again.",
  check_result: "Check what was already done before trying again: rokku chat",
  reconnect_service: "Reconnect the service: rokku connector list", ask_again: "Ask again.",
  buy_credits: "Your Rokku credits have run out: rokku billing",
  wait_for_reset: "Wait for the usage limit to reset.", see_task_card: "See the task: rokku task list",
})) {
  failureAction = action;
  assert.ok((await api.run(["ask", "retry me"])).stderr.endsWith(`rokku: the reply failed. ${phrase}`));
}

const imageDir = mkdtempSync(join(tmpdir(), "rokku-ask-image-"));
const png = join(imageDir, "photo.png"), jpeg = join(imageDir, "photo.jpg"), text = join(imageDir, "bad.txt");
const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const jpegBytes = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==", "base64");
writeFileSync(png, pngBytes);
writeFileSync(jpeg, jpegBytes);
writeFileSync(text, "not an image");
const beforeUploads = api.requests.length;
const invalidImage = await api.run(["ask", "look", "--image", text, "--no-wait"]);
assert.equal(invalidImage.code, 64);
assert.match(invalidImage.stderr, /bad\.txt: .*50 MB/);
assert.equal(api.requests.length, beforeUploads);
const missingImage = await api.run(["ask", "look", "--image", join(imageDir, "missing.png"), "--no-wait"]);
assert.equal(missingImage.code, 64);
assert.match(missingImage.stderr, /missing\.png: /);
assert.equal(api.requests.length, beforeUploads);
const wrongBytes = join(imageDir, "wrong.png");
writeFileSync(wrongBytes, "not a PNG");
assert.equal((await api.run(["ask", "look", "--image", wrongBytes, "--no-wait"])).code, 64);
assert.equal((await api.run(["ask", "look", ...Array.from({length: 5}, () => ["--image", png]).flat(), "--no-wait"])).code, 64);
assert.equal(api.requests.length, beforeUploads);
const oversized = join(imageDir, "large.png");
writeFileSync(oversized, ""); truncateSync(oversized, 50 * 2**20 + 1);
assert.equal((await api.run(["ask", "look", "--image", oversized, "--no-wait"])).code, 64);
assert.equal(api.requests.length, beforeUploads);
const pictured = await api.run(["ask", "look", "--image", png, "--image", jpeg, "--no-wait"]);
assert.equal(pictured.code, 0, pictured.stderr);
assert.deepEqual(uploadSteps.map(step => step[0]), ["create", "put", "complete", "ready", "create", "put", "complete", "ready"]);
assert.deepEqual(sent.body.content.slice(1).map(block => block.payload.source), attachmentIds.map(attachment_id => ({kind: "attachment", attachment_id})));
assert.deepEqual(sent.body.content.map(block => block.type), ["text", "image", "image"]);
assert.deepEqual(api.requests.filter(r => r.route === "POST /v1/agents/{agent_id}/attachments").map(r => r.body), [
  {filename: "photo.png", size_bytes: pngBytes.length, declared_mime_type: "image/png"},
  {filename: "photo.jpg", size_bytes: jpegBytes.length, declared_mime_type: "image/jpeg"},
]);
assert.ok(api.requests.filter(r => r.route.includes("/attachments") && r.route.startsWith("POST ")).every(r => r.headers["idempotency-key"]));
assert.deepEqual(uploadSteps.filter(step => step[0] === "put").map(step => step[2]), [pngBytes, jpegBytes]);

scenario = "drop"; phoneAnswered = false;
const drop = await api.run(["ask", "add lunch"]);
assert.equal(drop.code, 0, drop.stderr);
assert.match(drop.stderr, /reconnecting/);
assert.match(drop.stdout, /Added\.$/, "the reply after the card arrives over the reopened stream");

scenario = "phone";
const phone = await api.run(["ask", "add lunch to my calendar"]);
assert.equal(phone.code, 0, phone.stderr);
assert.match(phone.stdout, /\[Allow Calendar access: finish this on your phone, in the Rokku app\]/);
assert.ok(!phone.stdout.includes("rokku answer"), "a phone-only card is not offered to the terminal");
assert.match(phone.stdout, /Added to your calendar\.$/, "ask waits for the reply after the phone answer");
assert.match(phone.stderr, /Waiting for the card/);

scenario = "busy";
const busy = await api.run(["ask", "and this?"]);
assert.equal(busy.code, 0); assert.equal(busy.stdout, "Mine.", "an earlier run ending does not end this ask");

scenario = "silent";
const quiet = await api.run(["ask", "hi"]);
assert.equal(quiet.code, 0); assert.match(quiet.stderr, /chose not to reply/);
const noWait = await api.run(["ask", "--no-wait", "hi"]);
assert.match(noWait.stdout, /Sent \(message u1\)/);
assert.equal((await api.run(["ask"], "")).code, 64);

// Exercise each stream regression with its own fake SSE sequence.
for (const regression of ["resync", "resync-running", "upgrade", "token-401", "isolation", "cards", "image-row"]) {
  scenario = regression; opened = 0; infos = 0; refreshed = 0;
  const before = api.requests.length;
  const value = await api.run(["ask", "regression"]);
  const streams = api.requests.slice(before).filter(r => r.route.endsWith("/stream"));
  if (regression === "resync") {
    assert.equal(value.code, 0, value.stderr); assert.match(value.stdout, /Recovered/);
    assert.equal(streams.length, 1);
  } else if (regression === "resync-running") {
    assert.equal(value.code, 0, value.stderr); assert.match(value.stdout, /Recovered/); assert.match(value.stdout, /After/);
    assert.equal(streams.length, 2);
  } else if (regression === "upgrade") {
    assert.equal(value.code, 5, value.stderr);
    assert.match(value.stderr, /This chat needs a newer rokku CLI\. Update it/);
    assert.equal(streams.length, 1);
  } else if (regression === "token-401") {
    assert.equal(value.code, 0, value.stderr); assert.ok(refreshed > 0);
    assert.equal(streams.at(-1).headers.authorization, "Bearer fresh");
    assert.equal(streams.length, 2);
  } else if (regression === "isolation") {
    assert.equal(value.code, 0, value.stderr); assert.equal(value.stdout, "Mine.");
  } else if (regression === "cards") {
    assert.equal(value.code, 0, value.stderr); assert.match(value.stdout, /First/); assert.match(value.stdout, /Second/);
    assert.equal(value.stdout.match(/First/g).length, 1);
  } else if (regression === "image-row") {
    assert.equal(value.code, 0, value.stderr); assert.match(value.stdout, /finish this on your phone/);
  }
}

upload.closeAllConnections(); upload.close();
api.close();
console.log("ok — rokku ask streams the reply to its own message and ends with its run");
