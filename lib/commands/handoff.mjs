import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {CliError, EXIT, fail, usage, request, readStdin, sleep, print} from "../core.mjs";

const PROMPT = 'Usage: rokku handoff "<what you did>" | --file note.md | -';
export const HANDOFF_HELP = `When you finish a whole piece of work on the user's Rokku account, run rokku handoff once, with a sentence or two on what you did and why. It wakes Rokku in its main chat with your note and the account changes made since the last handoff; Rokku decides whether to tell the user anything.
- Don't list every change: Rokku gets the list of changes on its own.
- Don't hand off after each change. Other commands only record their changes and don't wake Rokku.
- Use handoff, not rokku say or rokku ask, to tell Rokku what you changed: those speak as the user.
The note is at most 2000 characters; Rokku takes up to 30 handoffs an hour.`;

const delays = process.env.NODE_ENV === "test" && process.env.ROKKU_HANDOFF_RETRY_DELAYS
  ? process.env.ROKKU_HANDOFF_RETRY_DELAYS.split(",").map(Number) : [2_000, 5_000];

export const commands = {
  handoff: {
    usage: 'rokku handoff "<what you did>" | --file note.md | -   when a whole piece of work is done, wake Rokku with your note and the account changes',
    flags: ["file"],
    async run(config, positional, flags) {
      const raw = flags.file ? flags.file === "-" ? await readStdin() : readFileSync(flags.file, "utf8")
        : positional.length === 1 && positional[0] === "-" ? await readStdin()
        : positional.length ? positional.join(" ") : process.stdin.isTTY ? "" : await readStdin();
      const text = raw.trim();
      if (!text) usage(PROMPT);
      const length = [...text].length;
      if (length > 2000) usage(`The note is ${length} characters; keep it to 2000. Rokku gets the list of changes on its own, so say only what you did and why.`);
      const body = {text, client_request_id: randomUUID()};
      let result;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await request(config, "POST /v1/agents/{agent_id}/handoffs", {body});
          break;
        } catch (error) {
          if (error.status === 409 && error.message.includes("Agent name unavailable"))
            fail("Rokku can't take a handoff until the user has named it in the Rokku App. Ask the user to open the App and finish naming Rokku, then run this again.", EXIT.conflict);
          if (error.status === 429)
            fail("Rokku has had 30 handoffs in the last hour. Wait a while, and hand off once a whole piece of work is done.", EXIT.unavailable);
          // Retry only when no HTTP answer came back (network failure, timeout) or the server failed.
          const retryable = error instanceof CliError ? error.status >= 500 : true;
          if (attempt >= delays.length || !retryable) throw error;
          await sleep(delays[attempt]);
        }
      }
      print(`Rokku has your note and the account changes (handoff ${result.handoff_id}). It decides whether to tell the user anything; read any reply with rokku chat.`);
    },
  },
};
