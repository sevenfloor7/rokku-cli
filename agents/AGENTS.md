## Rokku

The user's Rokku account (their personal-agent phone app) is available through the `rokku` CLI. Run `rokku help` for commands. Everything you change shows up on their phone.

- Check `rokku whoami` first. If it fails, ask the user to run `rokku login`.
- Use direct commands for creations, data, Home, themes, automations, tasks, connectors and model Keys. Use `rokku ask "…"` for anything else Rokku can do, including what runs on the user's phone (some actions need the user to confirm there); say that the message comes from a coding agent on the laptop, and send only what the user asked to hand over.
- Never ask for or handle a key, token or password. Commands that need one prompt the user; ask the user to run them.
- If `rokku ask` prints a card, don't answer it yourself: tell the user what it asks and where to answer (their phone, or the `rokku answer <id>` it names, in their own terminal).
- Pass `--yes` to a command that cannot be undone only when the user asked for that exact change.
- Memory is read-only. Themes: rokku theme values lists every key you can change, grouped by kind, with its current value; name kinds (rokku theme values <kind>...) to see what each accepts. rokku theme set, generate and image change it the way the Rokku agent does (readability is repaired for you), and rokku theme save, apply, undo and reset manage saved themes. Images can be your own PNG, JPEG or SVG files.
- To make a creation or an automation, read the rokku skill (`skills/rokku/SKILL.md` in the rokku-cli package) for the manifest, Worker and definition shapes. Before making a Creation, run rokku guide <dir> and read .rokku/guide/: it is what the Rokku agent reads. Where it names the agent's own tools, use rokku check (checks and renders), rokku create or push (publishes), and rokku home (Home placement). Before writing a Home card, run `rokku card-guide <dir>` and read what it writes: the card guide, the components and the user's theme.
- To change a creation: `rokku pull <creation> <new dir>`, edit, `rokku check`, `rokku push`, each with `--note "…"` saying in a sentence or two what changed. If push says the creation changed, pull again and redo the change on top. Keep the creation's `AGENT.md` true to how it works. `rokku check` saves renders of the page and Home card in `<dir>/.rokku/renders/`; look at them before pushing.
