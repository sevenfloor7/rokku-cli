// Large replies come back as references read in pieces: a message as a manifest of blocks, a block, card
// or Task as fragments behind a cursor. These put the full object back together.
import {fail, request} from "./core.mjs";

const CHAT = {"X-Rokku-Chat-Protocol": "7"};
const INCOMPLETE = "Rokku's response did not arrive complete; try again";
const messageRoute = "/v1/agents/{agent_id}/conversations/{conversation_id}/messages/{message_id}";

export async function readFragments(config, route, params, cursor, headers = {}, check) {
  let text = "";
  for (let page = 0; ; page++) {
    if (page >= 1000) fail(INCOMPLETE);
    const part = await request(config, route, {params, query: cursor ? {cursor} : {}, headers});
    if (check) check(part, text);
    text += part.fragment;
    cursor = part.next_cursor;
    if (!cursor) return text;
  }
}

export async function loadMessage(config, delivery) {
  if (delivery.message) return delivery.message;
  const params = {conversation_id: config.conversation_id, message_id: delivery.message_id};
  const detail = await request(config, `GET ${messageRoute}`, {params, headers: CHAT});
  if (detail.delivery.message) return detail.delivery.message;
  const {metadata, block_count} = detail.delivery;
  const entries = [];
  let cursor;
  for (let page = 0; ; page++) {
    if (page >= 1000) fail(INCOMPLETE);
    const part = await request(config, `GET ${messageRoute}/blocks`, {params, query: {limit: 100, cursor}, headers: CHAT});
    entries.push(...part.blocks);
    cursor = part.next_cursor;
    if (!cursor) break;
  }
  if (entries.length !== block_count) fail(INCOMPLETE);
  entries.sort((a, b) => a.block_index - b.block_index);
  const content = [];
  for (const entry of entries) {
    if (entry.block) { content.push(entry.block); continue; }
    const blockParams = {...params, block_id: entry.block_id};
    let encoding;
    const text = await readFragments(config, `GET ${messageRoute}/blocks/{block_id}/content`, blockParams, undefined, CHAT,
      part => { encoding ??= part.encoding; if (part.encoding !== encoding) fail(INCOMPLETE); });
    if (encoding === "utf8_text") content.push({id: entry.block_id, type: "text", payload: {text}});
    else if (encoding === "block_json") {
      try { content.push(JSON.parse(text)); } catch { fail(INCOMPLETE); }
    } else fail(INCOMPLETE);
  }
  return {...metadata, content};
}
