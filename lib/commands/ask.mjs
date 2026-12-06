// rokku ask: send a message to the user's main Rokku conversation and stream the reply here.
// The conversation's SSE stream (chat protocol 7) is opened and caught up before the message is sent,
// so nothing the agent says in reply is missed. Text streams as it is written; cards (creations, tasks,
// approvals) print as one line each. The command ends when the run the message started ends.
import {randomUUID} from "node:crypto";
import {readFileSync, statSync} from "node:fs";
import {basename, extname} from "node:path";
import {EXIT, fail, usage, sleep, request, routePath, apiBase, readStdin, seconds, personAtTerminal, nearExpiry, refresh} from "../core.mjs";
import {answerCard, answerableHere, getCard, reportCapabilities} from "../cards.mjs";
import {uploadImage} from "./themes.mjs";
import {loadMessage} from "../messages.mjs";

const CHAT = {"X-Rokku-Chat-Protocol": "7"};
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
// Runs that owe the user a reply: a message, or an answer to a card. A missing trigger counts as one.
const USER_RUNS = new Set(["user_message", "user_action"]);
const out = text => process.stdout.write(text);
const ACTIVITY = {
  memory: "checking its memory", web: "searching the web", files: "reading files",
  connector: "using a connected service", device: "using your phone", artifact: "working on a Creation",
  task_start: "starting a task", schedule: "setting up a schedule", settings: "changing settings", working: "working",
};
const NEXT_ACTION = {
  reconnect_key: "Your model Key needs reconnecting: rokku key list",
  top_up_provider: "Top up your model provider's balance, then try again.",
  switch_model: "Switch to another model: rokku model", retry: "Try again.",
  retry_later: "Try again in a little while.", shorten_request: "Shorten the message and try again.",
  check_result: "Check what was already done before trying again: rokku chat",
  reconnect_service: "Reconnect the service: rokku connector list", ask_again: "Ask again.",
  buy_credits: "Your Rokku credits have run out: rokku billing",
  wait_for_reset: "Wait for the usage limit to reset.", see_task_card: "See the task: rokku task list",
};
const IMAGE_MIMES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".heic": "image/heic", ".heif": "image/heif"};
const IMAGE_LIMIT = 50 * 2**20;
const IMAGE_FORMATS = "PNG, JPEG, WebP, GIF, HEIC or HEIF up to 50 MB";
export function imageFiles(files = [], {extensions = Object.keys(IMAGE_MIMES), limit = IMAGE_LIMIT, invalid = file => `${file}: ${IMAGE_FORMATS}`} = {}) {
  if (files.length > 4) usage("Use up to 4 images.");
  return files.map(file => {
    let stat;
    try { stat = statSync(file); } catch { usage(`${file}: file not found`); }
    const ext = extname(file).toLowerCase();
    const mime = extensions.includes(ext) && IMAGE_MIMES[ext];
    if (!stat.isFile() || !mime || stat.size < 1 || stat.size > limit) usage(invalid(file));
    const bytes = readFileSync(file);
    const heif = bytes.subarray(4, 8).toString() === "ftyp" && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(bytes.subarray(8, 12).toString());
    const valid = mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      : mime === "image/jpeg" ? bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
      : mime === "image/webp" ? bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"
      : mime === "image/gif" ? /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString()) : heif;
    if (!valid) usage(invalid(file));
    return {file, bytes, mime};
  });
}

// Frames of an SSE body: blank-line separated, "event:" names the kind, "data:" lines carry JSON.
async function* frames(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, {stream: true});
    for (let end; (end = buffer.search(/\r?\n\r?\n/)) >= 0; ) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
      const data = raw.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
      if (data) yield JSON.parse(data);
    }
  }
}

const blockText = block => block.type === "text" ? block.payload?.text ?? "" : `[${block.fallback_text ?? block.type}]`;

// Cards. A person at this terminal answers the ones a terminal can; anyone else (a coding agent, an MCP
// client) is told the command that lets the person answer. Cards only the phone can do (device and
// phone permissions) are pointed to the phone. Either way the reply goes on after the card, so ask
// keeps waiting: `cards` counts the cards shown, `pending` holds the ones nobody has answered yet.
async function show(config, block, cards, pending) {
  if (block.type === "task_ref") {
    out(`${blockText(block)}\n`);
    return out(`Follow this task with: rokku task wait ${block.payload.task_id}\n`);
  }
  if (block.type !== "interaction_ref") return out(`${blockText(block)}\n`);
  const id = block.payload?.interaction_id, label = block.fallback_text ?? "Rokku is asking you something";
  let card = null;
  try { card = await getCard(config, id); } catch { /* shown below as a card to answer */ }
  if (card && card.state !== "pending") return out(`[${label}: ${card.state}]\n`);
  cards.count++;
  if (card && !answerableHere(card)) { pending.add(id); return out(`\n[${label}: finish this on your phone, in the Rokku app]\n`); }
  if (!personAtTerminal() || config.client_kind !== "cli") {
    pending.add(id);
    return out(`\n[${label}: the user answers with \`rokku answer ${id}\` in a terminal, or in the Rokku app]\n`);
  }
  try { out(`${await answerCard(config, id)}\n`); }
  catch (error) { pending.add(id); out(`[${label}: ${error.message}]\n`); }
}

// The stream can drop while a card waits for its answer (a laptop on flaky Wi-Fi, a server restart).
// It is reopened after the last durable event, up to RECONNECTS times; text deltas are not replayed,
// so what was missed arrives with the committed message.
const RECONNECTS = 5;
const dropped = error => ["fetch failed", "terminated"].includes(error?.message) || /^(UND_ERR|ECONN|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN)/.test(error?.cause?.code ?? error?.code ?? "");

// Text is compared without whitespace: the Host splits a reply into messages after streaming it,
// so the committed messages carry the streamed text with different blank lines and new ids.
const squeeze = text => text.replace(/\s+/g, "");
// The part of `text` after its first `count` non-whitespace characters.
function after(text, count) {
  let i = 0;
  for (; i < text.length && count > 0; i++) if (!/\s/.test(text[i])) count--;
  return text.slice(i);
}

export async function ask(config, text, {wait = true, timeout = 600, images = []} = {}) {
  await reportCapabilities(config);
  if (config.client_kind !== "cli") process.stderr.write("(This login predates CLI cards; run rokku login again to answer Rokku's cards in the terminal.)\n");
  // Read the stream position first, then subscribe and wait until replay is done, then send.
  const info = await request(config, "GET /v1/user/info");
  const agent = info.agents.find(a => a.agent_id === config.agent_id) ?? fail("This login's agent is gone; run rokku login again");
  const send = async () => {
    const content = [{id: randomUUID(), type: "text", payload: {text}}];
    for (const image of images) {
      const attachment_id = await uploadImage(config, image.file, image.bytes, image.mime);
      content.push({id: randomUUID(), type: "image", payload: {source: {kind: "attachment", attachment_id}},
        fallback_text: basename(image.file)});
    }
    return request(config, "POST /v1/agents/{agent_id}/conversations/{conversation_id}/messages", {
      params: {conversation_id: config.conversation_id}, headers: CHAT, body: {content}});
  };
  if (!wait) return send();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout * 1000);
  let cursor = agent.initial_stream_cursor || undefined;
  const open = async () => {
    const {path} = routePath(config, "GET /v1/agents/{agent_id}/conversations/{conversation_id}/stream",
      {conversation_id: config.conversation_id}, {after_cursor: cursor});
    if (nearExpiry(config)) await refresh(config);
    const fetchStream = () => fetch(apiBase(config) + path, {signal: controller.signal,
      headers: {Authorization: `Bearer ${config.access_token}`, Accept: "text/event-stream", ...CHAT}});
    let response = await fetchStream();
    if (response.status === 401) { await refresh(config); response = await fetchStream(); }
    if (!response.ok || !(response.headers.get("content-type") ?? "").startsWith("text/event-stream"))
      fail(`Could not open the conversation stream: HTTP ${response.status}`, response.status === 401 ? EXIT.login : EXIT.unavailable);
    return response;
  };

  // A run that was already going when we sent belongs to an earlier message; its end is not ours.
  const earlier = agent.foreground_run?.run_id;
  let accepted = null, run = null, replied = false;
  const cards = {count: 0}, pending = new Set(), shown = new Set(), seen = new Set();
  const activities = new Map(), previews = new Map(), previewed = new Set();
  let nextAction;
  // Streamed text, without whitespace, and how much of it committed messages have accounted for.
  let streamed = "", used = 0, last = "\n";
  const write = chunk => { if (chunk) { out(chunk); last = chunk.at(-1); } };
  const endLine = () => { if (last !== "\n") write("\n"); };
  // A newer revision of a streamed message restarts it; the terminal can't take text back, so
  // streaming of that message stops there and its committed text fills in what was not printed.
  const revisions = new Map(), stopped = new Set();
  const live = event => {
    if (!revisions.has(event.message_id)) revisions.set(event.message_id, event.revision);
    if (revisions.get(event.message_id) !== event.revision) stopped.add(event.message_id);
    return !stopped.has(event.message_id);
  };
  const showBlock = async (block, messageId) => {
    const key = block.id && `${messageId}:${block.id}`;
    if (key && shown.has(key)) return;
    if (key) shown.add(key);
    endLine();
    await show(config, block, cards, pending);
    last = "\n";
  };
  const showPreviews = (id, links) => {
    if (!links?.length || previewed.has(id)) return;
    previewed.add(id);
    for (const link of links ?? []) if (link.status === "ok") out(`↳ ${link.title ?? link.domain} — ${link.domain} ${link.url}\n`);
  };
  // Prints what streaming did not: the text not streamed yet, then cards not shown yet.
  const commit = async message => {
    const body = message.content.filter(block => block.type === "text").map(block => block.payload?.text ?? "").join("");
    const want = squeeze(body), left = streamed.slice(used);
    if (want && left.startsWith(want)) used += want.length;
    else {
      const rest = left && want.startsWith(left) ? after(body, left.length) : body;
      if (rest === body) endLine();
      write(/\s/.test(last) ? rest.trimStart() : rest);
      used = streamed.length;
    }
    if (used === streamed.length) endLine();
    for (const block of message.content) if (block.type !== "text") await showBlock(block, message.message_id);
    showPreviews(message.message_id, previews.get(message.message_id) ?? message.link_previews);
  };

  // An assistant message of this reply: not one already printed, and not another run's (Host messages have no run).
  const take = async message => {
    if (message.role !== "assistant" || seen.has(message.message_id) || (run && message.run_id && message.run_id !== run)) return;
    seen.add(message.message_id);
    replied = true;
    await commit(message);
  };

  try {
    let response = await open();
    for (let reconnects = 0; ; ) {
      let resync = false;
      try {
        if (response) for await (const event of frames(response.body)) {
          if (event.cursor) cursor = event.cursor;
          if (event.kind === "stream.caught_up" && !accepted) { accepted = await send(); continue; }
          if (!accepted) continue;
          if (event.kind === "resync.required") { resync = true; break; }
          if (event.kind === "protocol.upgrade_required")
            fail("This chat needs a newer rokku CLI. Update it (git -C rokku-cli pull && npm install -g ./rokku-cli), then read the reply with: rokku chat", EXIT.unavailable);
          if (event.kind === "run.activity_changed" && run && event.run_id === run &&
              Object.hasOwn(ACTIVITY, event.activity) && event.revision > (activities.get(run) ?? 0)) {
            activities.set(run, event.revision);
            process.stderr.write(`rokku: Rokku is ${ACTIVITY[event.activity]}…\n`);
          } else if (event.kind === "message.link_previews") {
            previews.set(event.message_id, event.link_previews);
            if (seen.has(event.message_id)) showPreviews(event.message_id, event.link_previews);
          }
          if (event.kind === "assistant.text_delta") {
            if ((!run || !event.run_id || event.run_id === run) && live(event)) { streamed += squeeze(event.text_delta); write(event.text_delta); }
          } else if (event.kind === "assistant.block_ready") {
            if ((!run || !event.run_id || event.run_id === run) && live(event)) await showBlock(event.block, event.message_id);
          } else if (event.kind === "message.created") {
            const seq = event.delivery.message?.message_seq ?? event.delivery.message_seq;
            if (seq <= accepted.message_seq) continue;
            const message = await loadMessage(config, event.delivery);
            await take(message);
          } else if (event.kind === "interaction.updated" && pending.has(event.interaction_id)) {
            if ((await getCard(config, event.interaction_id)).state !== "pending") pending.delete(event.interaction_id);
          } else if (event.kind === "run.status_changed" && USER_RUNS.has(event.trigger ?? "user_message") && event.run_id !== earlier) {
            run ??= event.run_id;
            if (event.run_id === run && TERMINAL.has(event.state)) {
              endLine();
              if (event.state !== "completed") {
                if (!nextAction && event.state === "failed") {
                  try {
                    const message = await loadMessage(config, {message_id: accepted.message_id});
                    nextAction = message.processing_error?.next_action;
                  } catch { /* The run state still reports the failure. */ }
                }
                const phrase = Object.hasOwn(NEXT_ACTION, nextAction) ? NEXT_ACTION[nextAction] : null;
                process.stderr.write(`rokku: the reply ${event.state}${event.state === "failed" && phrase ? `. ${phrase}` : ""}\n`);
                process.exitCode = EXIT.error; return accepted;
              }
              // A card was shown: the answer starts a new run (user_action) that carries the reply on.
              if (cards.count) {
                cards.count = 0; run = null;
                if (pending.size) process.stderr.write("(Waiting for the card to be answered…)\n");
                continue;
              }
              if (!replied) process.stderr.write("(Rokku chose not to reply)\n");
              return accepted;
            }
          }
        }
        if (!accepted) break;
      } catch (error) {
        if (error.name === "AbortError" || !accepted || !dropped(error)) throw error;
      }
      if (++reconnects > RECONNECTS) break;
      if (resync) {
        const fresh = await request(config, "GET /v1/user/info");
        const current = fresh.agents.find(a => a.agent_id === config.agent_id)
          ?? fail("This login's agent is gone; run rokku login again");
        cursor = current.initial_stream_cursor || undefined;
        let after_message_seq = accepted.message_seq;
        for (;;) {
          const page = await request(config, "GET /v1/agents/{agent_id}/conversations/{conversation_id}/messages", {
            params: {conversation_id: config.conversation_id}, query: {after_message_seq, limit: 50}, headers: CHAT});
          for (const delivery of page.messages) {
            await take(await loadMessage(config, delivery));
          }
          if (!page.next_after_message_seq) break;
          after_message_seq = page.next_after_message_seq;
        }
        if (!current.foreground_run && !pending.size) {
          endLine();
          if (!replied) process.stderr.write("(Rokku chose not to reply)\n");
          return accepted;
        }
        const foreground = current.foreground_run;
        if (!run && foreground && USER_RUNS.has(foreground.trigger ?? "user_message") && foreground.run_id !== earlier)
          run = foreground.run_id;
        response = await open();
        continue;
      }
      process.stderr.write("(The connection to Rokku dropped; reconnecting…)\n");
      await sleep(Math.min(16, 2 ** reconnects) * 1000);
      try { response = await open(); }
      catch (error) { if (error.name === "AbortError" || !dropped(error)) throw error; response = null; }
    }
    fail("The conversation stream closed before Rokku finished; read the rest with: rokku chat", EXIT.unavailable);
  } catch (error) {
    if (error.name === "AbortError") {
      process.stderr.write(pending.size ? `rokku: the card is still waiting for an answer after ${timeout}s; the reply will follow in the app (rokku chat shows it)\n`
        : `rokku: no end of the reply within ${timeout}s; it keeps going in the app (rokku chat shows it)\n`);
      process.exitCode = EXIT.notYet;
      return accepted;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

const words = async (positional, flags) => {
  const text = flags.file ? readFileSync(flags.file === "-" ? 0 : flags.file, "utf8") : positional.join(" ") || await readStdin();
  if (!text.trim()) usage("Usage: rokku ask \"text\" | --file prompt.md | stdin [--image <file>]... [--no-wait] [--timeout 600]");
  return text;
};

export const commands = {
  ask: {
    usage: "rokku ask \"text\" | --file f | stdin [--image <file>]... [--no-wait] [--timeout S]   message your Rokku agent as you and stream its reply",
    async run(config, positional, flags) {
      const text = await words(positional, flags);
      const images = imageFiles(flags.image);
      const accepted = await ask(config, text, {wait: !flags["no-wait"], timeout: seconds(flags, "timeout", 600, 5), images});
      if (flags["no-wait"]) process.stdout.write(`Sent (message ${accepted.message_id}). Read the reply with: rokku chat\n`);
    },
  },
};
