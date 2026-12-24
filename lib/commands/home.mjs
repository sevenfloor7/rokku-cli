// The phone's Home: which creations are on it, in what order, at what size and version.
import {fail, usage, request, print, table, confirm} from "../core.mjs";
import {findCreation} from "../creations.mjs";

async function homeItem(config, ref) {
  const [home, creation] = await Promise.all([request(config, "GET /v1/home/layout"), findCreation(config, ref, {exact: true})]);
  const item = home.items.find(entry => entry.artifact_id === creation.artifact_id);
  if (!item) fail(`${creation.title} is not on your Home`);
  return {home, item, creation};
}

const patch = (config, home, item, change) => request(config, "PATCH /v1/home/artifacts/{artifact_id}", {
  params: {artifact_id: item.artifact_id}, body: {expected_revision: home.revision, ...change}});
// Rokku ranks the item the way the Agent places one (home_position): it takes that place and every
// other item keeps its relative order. Place N is before the item now N-th among the others.
function position(home, item, index) {
  const others = home.items.filter(entry => entry.artifact_id !== item.artifact_id);
  if (index === 0) return "top";
  if (index >= others.length) return "bottom";
  return {relation: "before", artifact_id: others[index].artifact_id};
}

const SIZES = {s: "icon", m: "card", l: "wide"};
const iconNote = "Size s shows only the icon. Use m or l to show the card.";
async function hasCard(config, creation, version) {
  const view = await request(config, "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/versions/{version}",
    {params: {artifact_id: creation.artifact_id, version}});
  return Boolean(view.manifest?.rn_card);
}
function grid(home) {
  print(`Home on an iPhone (${home.columns} columns):`);
  for (const row of home.rows) print(`  ${row}`);
}
async function preview(config, home, item, change) {
  const layout = await request(config, "POST /v1/home/artifacts/{artifact_id}/preview", {
    params: {artifact_id: item.artifact_id}, body: {expected_revision: home.revision, ...change}});
  print("Preview only; nothing changed. Home would look like this:");
  grid(layout);
  const placed = layout.items.find(entry => entry.artifact_id === item.artifact_id);
  if (placed) print(`${placed.title} would be at row ${placed.row + 1}, column ${placed.column + 1}.`);
}
async function place(config, artifactId) {
  const {items} = await request(config, "GET /v1/home/layout");
  const item = items.find(item => item.artifact_id === artifactId);
  return item ? `${item.title} is now at row ${item.row + 1}, column ${item.column + 1} of Home.` : "";
}

export const commands = {
  home: {
    usage: "rokku home [list | add <creation> [--size s|m|l] [--version N] [--preview] | size <creation> s|m|l [--preview] | move <creation> --top|--bottom|--slot N|--after <other>|--before <other> [--preview] | version <creation> N | remove <creation>... [--yes]]   s icon (shows manifest icon_symbol instead of Card.tsx); m card; l wide card",
    async run(config, [verb = "list", ref, value, ...more], flags) {
      if (verb === "list") {
        const home = await request(config, "GET /v1/home/layout");
        if (flags.raw) return print(home);
        const versions = new Map((await request(config, "GET /v1/home/artifacts")).items.map(item => [item.artifact_id, item.artifact_version]));
        print(table(home.items, [["key", i => i.key], ["title", i => i.title], ["size", i => `${i.home_size} (${SIZES[i.home_size]})`],
          ["place", i => `row ${i.row + 1}, column ${i.column + 1}`], ["version", i => i.shared ? "shared" : `v${versions.get(i.artifact_id)}`], ["id", i => i.artifact_id]]));
        print("");
        return grid(home);
      }
      if (!ref) usage(`Usage: rokku home ${verb} <creation> ...`);
      if (verb === "add") {
        // Adding is the same PATCH as changing an item: a creation not on Home yet is placed there.
        const [home, creation] = await Promise.all([request(config, "GET /v1/home/layout"), findCreation(config, ref, {exact: true})]);
        if (home.items.some(entry => entry.artifact_id === creation.artifact_id)) fail(`${creation.title} is already on Home; change it with rokku home size/move/version`);
        const size = flags.size === undefined ? undefined : String(flags.size);
        if (size !== undefined && !(size in SIZES)) usage("--size is s (icon), m (card) or l (wide)");
        // Home shows the version that is running; a newer one still deploying is refused by the server.
        const version = flags.version === undefined ? creation.active_version ?? creation.latest_version : Number(flags.version);
        if (!Number.isInteger(version) || version < 1) usage("--version takes a version number");
        try {
          const change = {artifact_version: version, ...(size ? {home_size: size} : {})};
          if (flags.preview) return await preview(config, home, creation, change);
          await patch(config, home, creation, change);
        } catch (error) {
          if (error.details?.reason === "version_not_live") fail(`${creation.title} v${version} is not live yet (its deployment hasn't finished); wait a moment and retry` +
            (creation.active_version && creation.active_version !== version ? `, or add the running version: rokku home add ${creation.artifact_id} --version ${creation.active_version}` : ""));
          if (error.details?.reason !== "home_card_required") throw error;
          fail(`${creation.title} v${version} has no Home card. Run rokku card-guide <dir> before writing Card.tsx, then rokku push.`);
        }
        print(`${creation.title} v${version} is on your Home${size ? ` (${SIZES[size]})` : ""}.`);
        if (size === "s" && await hasCard(config, creation, version)) print(iconNote);
        const location = await place(config, creation.artifact_id);
        if (location) print(location);
        return;
      }
      if (verb === "remove") {
        // Every creation is found first, so a wrong name changes nothing.
        const items = [];
        for (const name of [ref, value, ...more].filter(name => name !== undefined)) items.push((await homeItem(config, name)).item);
        const titles = items.map(item => item.title).join(", ");
        const back = items.length > 1 ? "rokku home add <creation> puts one back" : `rokku home add ${items[0].artifact_id} puts it back`;
        await confirm(flags, `Taking ${titles} off your Home`, ` (${back})`);
        for (const item of items) {
          const home = await request(config, "GET /v1/home/layout");
          await request(config, "DELETE /v1/home/artifacts/{artifact_id}", {params: {artifact_id: item.artifact_id}, query: {expected_revision: home.revision}});
        }
        return print(items.length > 1
          ? `${titles} are off your Home. The creations themselves are kept; put one back with: rokku home add <creation>`
          : `${titles} is off your Home. The creation itself is kept; put it back with: rokku home add ${items[0].artifact_id}`);
      }
      if (more.length) usage(`Usage: rokku home ${verb} takes one creation`);
      const {home, item, creation} = await homeItem(config, ref);
      if (verb === "size") {
        if (!(value in SIZES)) usage("Usage: rokku home size <creation> s|m|l [--preview]   (s icon, m card, l wide)");
        if (flags.preview) return preview(config, home, item, {home_size: value});
        const version = value === "s" ? (await request(config, "GET /v1/home/artifacts")).items.find(entry => entry.artifact_id === item.artifact_id)?.artifact_version : undefined;
        await patch(config, home, item, {home_size: value});
        print(`${item.title} is now ${value} (${SIZES[value]}) on your Home.`);
        if (value === "s" && await hasCard(config, creation, version)) print(iconNote);
        return;
      }
      if (verb === "move") {
        const relatives = [flags.after, flags.before].filter(value => value !== undefined);
        const other = relatives.length ? home.items.find(entry => entry.artifact_id === relatives[0] || entry.title === relatives[0]) : null;
        if (relatives.length && !other) fail(`${relatives[0]} is not on your Home`);
        if (other?.artifact_id === item.artifact_id) fail("Pick another Creation to move it next to.");
        const otherIndex = other && home.items.filter(entry => entry.artifact_id !== item.artifact_id)
          .findIndex(entry => entry.artifact_id === other.artifact_id);
        if (other && otherIndex < 0) fail(`${other.title} is not on your Home`);
        const chosen = [flags.top && 0, flags.bottom && home.items.length, flags.slot !== undefined && Number(flags.slot),
          flags.after !== undefined && otherIndex + 1, flags.before !== undefined && otherIndex].filter(v => v !== false && v !== undefined);
        if (chosen.length !== 1 || !Number.isInteger(chosen[0]) || chosen[0] < 0)
          usage("Usage: rokku home move <creation> --top | --bottom | --slot N | --after <other> | --before <other> [--preview]");
        const change = {home_position: position(home, item, chosen[0])};
        if (flags.preview) return preview(config, home, item, change);
        await patch(config, home, item, change);
        print(`Moved ${item.title}; the App fits the rest of Home around it.`);
        const location = await place(config, item.artifact_id);
        if (location) print(location);
        return;
      }
      if (verb === "version") {
        const version = Number(value);
        if (!Number.isInteger(version) || version < 1) usage("Usage: rokku home version <creation> <N>");
        try { await patch(config, home, item, {artifact_version: version}); }
        catch (error) {
          if (error.details?.reason !== "version_not_live") throw error;
          // Only a version that is deployed and running can be on Home.
          if (!creation.active_version || version > creation.active_version) fail(`${item.title} v${version} is not live yet (its deployment hasn't finished); wait a moment and retry`);
          fail(`${item.title} v${version} is not running, so Home can't show it (v${creation.active_version} is). ` +
            `To bring v${version} back, ask Rokku to restore it (it publishes that version's source again as a new version): rokku ask "Restore ${item.title} v${version}"`);
        }
        return print(`Home shows ${item.title} v${version}.`);
      }
      usage(`Unknown home verb "${verb}"`);
    },
  },
};
