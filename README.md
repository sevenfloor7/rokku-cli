# Rokku CLI

[![npm](https://img.shields.io/npm/v/rokku-cli)](https://www.npmjs.com/package/rokku-cli)

[中文说明](https://github.com/sevenfloor7/rokku-cli/blob/master/docs/README.zh-CN.md)

Use your [Rokku](https://www.rokku.ai) account from the terminal, Claude Code, and Codex.

Rokku is a personal AI assistant on your iPhone. With this CLI, a coding agent on your laptop can build and update your Rokku Creations (the small apps on your Rokku Home screen), manage Home, themes, automations, connectors and model keys, and hand anything else to your Rokku agent. Everything it does lands in the same account, so you see the result on your phone right away.

- Zero dependencies. Needs Node.js 20.11 or newer.
- Works as a plain CLI, as a Claude Code skill, as Codex instructions, or as an MCP server.
- MIT licensed.
- On npm: [rokku-cli](https://www.npmjs.com/package/rokku-cli).

## What you can do

| Area | Examples |
| --- | --- |
| Creations | Create, pull, check and push new versions; see version history and bring an old version back as a new one; trash and restore; `rokku share`; usage |
| Creation data | Read and write a Creation's stored data; wait for or watch changes |
| Home | Add, remove, reorder and resize cards on your Home screen |
| Themes | Show, save, apply, switch, undo and share themes; add a theme someone shared |
| Theme editing | `rokku theme values`, `rokku theme set`, `rokku theme generate`, `rokku theme image`, `rokku theme image generate` |
| Avatar | `rokku avatar` |
| Creation guide | `rokku guide [<dir>]` |
| Automations and tasks | Create, edit, pause and delete scheduled automations; list, read, message and cancel tasks |
| Connectors and keys | Connect services (OAuth finishes in your browser), remove connections, see and stop the connector events a Creation gets, add your own model keys, switch the model Rokku runs on or its mode, see your key's balance |
| Chat, memory and account | Read, search and delete chat messages; read what Rokku remembers (read-only); connect an external memory library (any remote MCP server); see your plan and credits; export your account |
| Your Rokku agent | `rokku ask` sends a message and streams the reply. Use it for anything without a direct command, including things that run on your phone (calendar, reminders, photos and so on); when your phone needs to confirm, the card shows up there |

When you finish a whole piece of work on the user's account, run rokku handoff "…" once, with a sentence or two on what you did and why. It wakes Rokku with your note and the list of account changes, which Rokku gets on its own; other commands don't wake it. Don't hand off after each change, and don't use rokku say or rokku ask for this: they speak as the user.

Rokku's look: its avatar is not part of the theme. The theme styles the App, and no theme key (Character included) changes the avatar. To change the avatar, use rokku avatar: generate draws up to 3 candidates (from a description, a reference picture with --image, or both), and use <candidate_id> makes the chosen one Rokku's avatar; use --describe "…" skips the candidates. Each takes a few minutes and uses the user's Rokku credits, except picking a candidate that was Rokku's avatar before, which is quick and free. To use pictures you already have, rokku avatar upload <folder | picture.png> publishes them at once and for free (rokku help avatar gives the sizes). Rokku sees its new avatar from its next reply. To go back to the default look, ask Rokku with rokku ask.
Sharing: rokku share <creation> --on gives a code; people who join with it in the Rokku App can open the creation.

Changing the theme leaves your saved themes as they were. Give the changed theme a name with --name. rokku theme save keeps it: under the name of the saved theme it came from, it updates that one; under a new name, it saves a new one.

When you change a Creation from your laptop, your Rokku agent can see it: each version keeps a short note about what changed, and Home changes are recorded too. On your phone you can ask "what did I just change on my computer?"

## Install

You need Node.js 20.11 or newer (`node -v` shows yours). Then:

```bash
npm install -g rokku-cli
```

In mainland China, if npm is slow, install from the npmmirror copy instead:

```bash
npm install -g rokku-cli --registry=https://registry.npmmirror.com
```

To update later:

```bash
npm install -g rokku-cli@latest
```

`rokku --version` shows the version you have. To uninstall: `npm uninstall -g rokku-cli`.

Installed from a `git clone` before? Run `npm install -g rokku-cli` once (it replaces the clone install), run the skill command below again, and then you can delete the clone.

## Log in

```bash
rokku login
```

Enter your Rokku email and the code you receive. The laptop signs in as its own device, so your phone stays signed in. It appears in the Rokku app's device list as "Rokku CLI on \<your computer>", and you can revoke it there or with `rokku logout`.

You only need to do this once: the login lasts for weeks and renews itself as you use the CLI. Running `rokku login` again while it still works changes nothing and sends no code. To switch accounts, pass the other account's `--email`.

Check it worked:

```bash
rokku whoami
```

## Connect your coding agent

### Claude Code

Install the skill (it ships inside the npm package, so updating the CLI updates the skill too):

```bash
mkdir -p ~/.claude/skills && ln -sfn "$(npm root -g)/rokku-cli/skills/rokku" ~/.claude/skills/rokku
```

Or use the CLI as MCP tools:

```bash
claude mcp add rokku -- rokku mcp
```

### Codex

Add the Rokku instructions to Codex. This copies the instructions of the version you have; after an update, delete the old Rokku part of `~/.codex/AGENTS.md` before running it again (the MCP server below needs no such step):

```bash
mkdir -p ~/.codex && cat "$(npm root -g)/rokku-cli/agents/AGENTS.md" >> ~/.codex/AGENTS.md
```

Or add the MCP server:

```bash
codex mcp add rokku -- rokku mcp
```

Two Codex settings matter:

- If the server's `env` sets `PATH`, it must include the folder `node` is in. Otherwise the tools silently don't appear.
- `codex exec` needs `default_tools_approval_mode = "approve"` on the server. The default, `never`, blocks every tool call.

### Other MCP clients

Run `rokku mcp` as a stdio server.

## Quick examples

```bash
rokku creations                                   # list your creations
rokku pull "Reading List" ./reading-list          # download its source
#   ...edit the files, or let your coding agent edit them...
rokku push "Reading List" ./reading-list --note "Group books by month"
rokku home add "Reading List" --size m            # put it on Home
rokku ask "Make my theme warmer for the evening"  # hand something to your Rokku agent
```

Someone shared a Creation with you as a template? This needs no account:

```bash
npx rokku-cli@latest pull RK-XXXX-XXXX-XXXX ./my-version
```

Run `rokku help` for every command and flag.

## Commands

```
rokku login | logout | whoami | mcp
rokku ask "text" | --file f [--image <file>]... [--no-wait] [--timeout S]    message your Rokku agent as you; streams its reply
rokku handoff "<what you did>" | --file note.md | -   when a whole piece of work is done, wake Rokku with your note and the account changes
rokku answer <card id>                                   answer a card from your Rokku agent, in a terminal
rokku chat [--last 6] [--full] [--ids]                   read your Rokku agent's latest replies
rokku chat search <text> | delete <message id>...        search your chat; delete messages (you run it yourself)

rokku creations [--trashed] [--raw]
rokku create <dir> --note "…" [--title T]                publish local source as a new creation
rokku pull <creation> <dir> [--version N] [--force]
rokku pull <share code or link> <dir> [--force]          download a Creation someone shared as a template; no account needed
rokku card-guide [<dir>]                                 save the guide Rokku's Agent reads before making a Home card
rokku guide [<dir>]
rokku check <creation> <dir> | --new <dir> [--records <file>] [--no-render]   run the publication checks and render, publish nothing
rokku push <creation> <dir> --note "…" [--base N] [--title T]   publish the next version (--title renames it)
rokku versions <creation>
rokku trash <creation>  |  untrash <creation>
rokku share <creation> [--on [--nickname <your name>] | --off | --remove <member>]   share a creation by code; people who join it in the Rokku App can open it
rokku usage <creation> [--month YYYY-MM]
rokku secret list | set NAME --host HOST --creation C | delete NAME   keys a creation's backend may use

rokku data list|get|put|patch|delete|import|wait|watch <creation> <collection> …
rokku call <creation> <METHOD> <path> [--json '{…}']     raw request to the creation's backend

rokku home [list | add --size s|m|l [--preview] | size [--preview] | move --after <other>|--before <other> [--preview] | version | remove <creation>...]   s icon; m card; l wide card
rokku theme [show [--tokens] | list | save | apply | undo | reset | delete]
rokku theme preview [home] [chat] [--creation <c>] [<key>=<value>... | --file f] [--keep-overlay] [--out <dir>]
rokku theme values [<kind>...]  |  export [<file>]          the keys you changed, as a set --file file
rokku theme set <key>=<value>... [--reset k1,k2] [--keep-overlay] [--name <name>] | --file <changes.json|-> [--keep-overlay] [--write-back] [--name <name>]
rokku theme generate --accent #RRGGBB --neutral pure|warm|cool|tinted [--tinted-background] [--contrast high] [--name <name>]
rokku theme image [list | add <file> [--label L] | generate <prompt> --kind subject|background [--label L] [--aspect-ratio R] [--colors #RRGGBB,...] | remove <id>]
rokku theme share <saved theme> [--images] [--price <credits>] | share <saved theme> --off | shares | add <share code>
rokku avatar [show [--save <dir>] | generate [<description>] [--image <file>] [--count 1-3] [--out <dir>] | use <candidate_id> | use --describe "<description>" [--image <file>] | upload <folder | picture.png> [--name <name>] [--style illustration|pixel|grid] | wait <task_id> [--timeout S]]
rokku automation [list | show | create | edit | on | off | delete | fires]
rokku task [list | show | wait <id> [--timeout S] | message | cancel | retry]
rokku connector [list | catalog | connect | remove | allow | events | stop-event]
rokku connector connect --mcp-url URL --name N --unreviewed [--bearer] --placement memory_library   external memory library
rokku key [list | providers | add | label | rotate | remove | models]
rokku model [show | use | default | mode | usage]        the model Rokku runs on
rokku memory [--grep text] | files [dir] | read <path> | stats   read-only
rokku export [--out file]                                your chats and memory
rokku billing                                            your plan and credits (read-only)
rokku api [GET] </v1/...>                                raw API read; other methods need --write
```

`<creation>` is an id or a title. Reads accept part of a title; writes need the exact title, so a renamed Creation never gets changes meant for another.

## What stays with you

Some steps need you, not your coding agent, by design:

- **Logging in.** The agent asks you to run `rokku login`.
- **Answering cards.** When Rokku asks for a choice, a confirmation or a permission, you answer on your phone or with `rokku answer <id>` in your own terminal. The agent only tells you what is being asked.
- **Secrets.** Keys, tokens and connector credentials are read only from a hidden prompt or stdin, never from command arguments. Under MCP, commands that need one refuse and ask you to run them yourself.
- **Changes that can't be undone.** Deleting a theme, an automation, a connection or a key asks first. `--yes` answers for scripts; an MCP tool call can pass `yes` because the agent asks you before calling the tool. Deleting chat messages goes further: it runs only when you type yes yourself, never through a coding agent.

The CLI uses the same full-account session as the Rokku app, so keep it on your own computer. A login with narrower permissions is planned.

On macOS, login tokens live in the login keychain (item "rokku-cli"). Elsewhere, or with `ROKKU_TOKEN_STORE=file`, they live in `~/.config/rokku/config.json` with file mode 0600. `ROKKU_PROFILE=<name>` keeps a second login (a test account, say) apart: its own `config-<name>.json` and keychain item. Once a day the CLI checks npm and says on stderr when a newer version is out; `ROKKU_UPDATE_CHECK=0` turns that off.

## Costs

The CLI itself and your coding agent's own usage don't count toward Rokku. Work that Rokku does for you counts toward your Rokku usage, the same as in the app: replies to `rokku ask` and the tasks it starts, plus deploying and running your Creations.

## Troubleshooting

- **`EACCES` / permission denied during `npm install -g`.** Your Node was installed system-wide. Don't use `sudo`; install Node with [nvm](https://github.com/nvm-sh/nvm) or Homebrew (`brew install node`) and run the install again.
- **`rokku: command not found`.** npm's global bin folder isn't on your `PATH`. Run `npm prefix -g` and add its `bin` folder to `PATH`.
- **Behind a proxy.** The CLI follows `HTTPS_PROXY` / `HTTP_PROXY` on Node 24.14+ and 25.4+. On Node 22.21+ and 24.0–24.13, also set `NODE_USE_ENV_PROXY=1`. Older Node can't use a proxy, and the CLI says so when Rokku is unreachable.
- **Push says the Creation changed.** Someone (or your Rokku agent) published a newer version. Run `rokku pull` again and redo your change on top.

Exit codes for scripts: 0 ok, 1 error, 2 not yet (`data wait` / `data watch --once` / `task wait`), 3 not logged in, 4 conflict (someone changed it first), 5 Rokku unreachable or busy (retry later), 6 publication checks failed, 64 bad arguments.

## Contributing

See [CONTRIBUTING.md](https://github.com/sevenfloor7/rokku-cli/blob/master/CONTRIBUTING.md).

## License

[MIT](https://github.com/sevenfloor7/rokku-cli/blob/master/LICENSE)
