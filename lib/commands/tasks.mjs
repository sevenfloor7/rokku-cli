// Tasks the Rokku agent runs: list, read, wait, send an instruction, cancel, retry.
import {readFileSync} from "node:fs";
import {EXIT, fail, usage, request, print, table, when, everyPage, readStdin, seconds, sleep} from "../core.mjs";
import {readFragments} from "../messages.mjs";

const params = id => ({task_id: id});
// A Task too large for one response comes back as {task_id, version, content_cursor}; its full JSON is
// then read in fragments from that cursor.
async function get(config, id) {
  const task = await request(config, "GET /v1/agents/{agent_id}/tasks/{task_id}", {params: params(id)});
  if (!task.content_cursor) return task;
  const text = await readFragments(config, "GET /v1/agents/{agent_id}/tasks/{task_id}/content", params(id), task.content_cursor);
  return JSON.parse(text);
}

const FINISHED = ["completed", "cancelled", "failed"];
function detail(task) {
  return [`${task.title}  [${task.state}${task.waiting_reason ? `: ${task.waiting_reason}` : ""}]  updated ${when(task.updated_at)}`,
    task.description, task.result?.summary && task.result.summary !== task.description && `Result: ${task.result.summary}`,
    ...(task.result?.artifacts ?? []).map(artifact => `${artifact.title}  availability: ${artifact.availability ?? "unknown"}`),
    task.progress?.summary && `Progress: ${task.progress.summary}`,
    task.error && `Error: ${task.error.summary ?? task.error.code ?? JSON.stringify(task.error)}`].filter(Boolean).join("\n");
}

export const commands = {
  task: {
    usage: "rokku task [list [--state running,waiting] | show <id> | wait <id> [--timeout S] | message <id> \"text\" | --file f | cancel <id> | retry <id>]",
    async run(config, [verb = "list", id, ...words], flags) {
      if (verb === "list") {
        const state = flags.state === undefined ? undefined : String(flags.state);
        const listed = await everyPage(config, "GET /v1/agents/{agent_id}/tasks", {query: {state}, limit: 100});
        const items = [];
        for (const item of listed) items.push(item.content_cursor ? await get(config, item.task_id) : item);
        return print(flags.raw ? items : table(items, [["title", t => t.title], ["state", t => t.state], ["updated", t => when(t.updated_at)], ["id", t => t.task_id]]));
      }
      if (!id) usage(`Usage: rokku task ${verb} <task id>`);
      if (verb === "show" || verb === "wait") {
        const deadline = Date.now() + (verb === "wait" ? seconds(flags, "timeout", 600, 0) * 1000 : 0);
        for (;;) {
          const task = await get(config, id);
          if (verb === "show" || FINISHED.includes(task.state)) return print(flags.raw ? task : detail(task));
          if (task.waiting_reason) {
            print(`Waiting for you: ${task.waiting_reason}`);
            process.exitCode = EXIT.notYet;
            return;
          }
          if (Date.now() >= deadline) {
            print("Task is still running. Run rokku task wait again.");
            process.exitCode = EXIT.notYet;
            return;
          }
          await sleep(Math.min(3000, deadline - Date.now()));
        }
      }
      if (verb === "message") {
        const instruction = flags.file ? readFileSync(flags.file === "-" ? 0 : flags.file, "utf8") : words.join(" ") || await readStdin();
        if (!instruction.trim()) usage("Usage: rokku task message <id> \"what to change\"");
        const task = await get(config, id);
        if (FINISHED.includes(task.state)) fail(`${task.title} is ${task.state} and takes no more messages. To change what it did, ask Rokku: rokku ask "…"`);
        await request(config, "POST /v1/agents/{agent_id}/tasks/{task_id}/messages", {params: params(id), body: {instruction}});
        return print("Sent to the task.");
      }
      if (verb === "cancel") {
        const task = await request(config, "POST /v1/agents/{agent_id}/tasks/{task_id}/cancel", {params: params(id), body: {}});
        return print(`${task.title}: ${task.state}. To do it again, run the command that started it again, or ask Rokku: rokku ask "…"`);
      }
      if (verb === "retry") {
        const task = await get(config, id);
        if (task.state !== "failed" || !task.actions?.some(action => action.type === "retry_task"))
          fail(`${task.title} is ${task.state}; only a failed task can be retried. To do it again, run the command that started it again, or ask Rokku: rokku ask "…"`);
        const result = await request(config, "POST /v1/agents/{agent_id}/tasks/{task_id}/retry", {params: params(id), body: {expected_version: task.version}});
        const next = result.task?.task_id;
        return print(next ? `Retrying ${task.title} as task ${next}.` : `Retrying ${task.title}.`);
      }
      usage(`Unknown task verb "${verb}"`);
    },
  },
};
