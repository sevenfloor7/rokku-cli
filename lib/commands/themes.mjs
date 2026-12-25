// Themes: inspect and edit the current theme, and manage saved themes and images.
import {createHash, randomUUID} from "node:crypto";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {basename, extname, join} from "node:path";
import {EXIT, fail, usage, request, requestBody, print, table, when, confirm, everyPage, timed, transferTimeout, sleep, seconds, requireSecure} from "../core.mjs";
import {findCreation, listCreations} from "../creations.mjs";
import {currentRecords, downloadContent, RENDER_POLL} from "../source.mjs";

export const themeFacts = config => request(config, "GET /v1/design-tokens/current/facts");
const current = config => request(config, "GET /v1/design-tokens/current");
const expected = now => ({expected_revision: now.revision, expected_system_version: now.system_version, expected_theme_version: now.theme?.version ?? null});
// A saved theme deleted while in use stays the source with no name: the look is kept, now unsaved (as in the App).
const sourceTheme = async (config, now) => now.theme?.kind === "saved"
  ? (await everyPage(config, "GET /v1/design-token-themes", {limit: 100})).find(theme => theme.theme_id === now.theme.id) : null;
async function describe(config, now) {
  if (now.theme?.is_modified) {
    const source = await sourceTheme(config, now);
    return `${now.theme.name ? `"${now.theme.name}", changed and not saved yet` : "a changed theme, not named or saved yet"}${source ? ` (from "${source.name}")` : ""}`;
  }
  return now.theme?.kind === "saved" && !now.theme.name ? "your current look (not saved)" :
    now.theme?.kind === "saved" ? `"${now.theme.name}"` :
    now.theme?.kind === "builtin" ? `the built-in theme ${now.theme.name ?? now.theme.id}` : "the default theme";
}

// The default theme is the built-in "dot"; applying it without a version gets its newest preset that
// fits the user's system version (the App sends the version from its own bundled catalog instead).
const DEFAULT_BUILTIN = "dot";
const named = themes => themes.length ? `Saved themes: ${themes.map(theme => `"${theme.name}"`).join(", ")}; the default theme: ${DEFAULT_BUILTIN}` :
  `You have no saved themes yet; the default theme: ${DEFAULT_BUILTIN}`;

const factsVersion = facts => ({expected_revision: facts.revision, expected_system_version: facts.system_version});
const mutationResult = (result, flags) => {
  if (flags.raw) return print(result);
  print(`Theme updated (revision ${result.revision}).`);
  printReadability(result.readability_adjustments, result.readability_warnings);
  if (flags.verbose && result.unchanged_keys?.length) print(`  Already set, unchanged: ${result.unchanged_keys.join(", ")}`);
};

function printReadability(adjustments, warnings) {
  // One line per key: a key adjusted in several steps shows where it started and where it ended.
  const merged = new Map();
  for (const {key, from, to, reason} of adjustments ?? [])
    merged.set(key, {from: merged.get(key)?.from ?? from, to, reason: merged.get(key)?.reason ?? reason});
  for (const [key, {from, to, reason}] of merged)
    print(`  Adjusted for readability: ${key} from ${from} to ${to}${reason ? ` (${reason})` : ""}`);
  for (const warning of warnings ?? []) print(`  Still hard to read in ${warning.appearance} mode: ${warning.foreground} (${warning.foreground_value}) on ${warning.background} (${warning.background_value})`);
}

async function mutate(config, route, body, flags) {
  try {
    const result = await request(config, route, {body});
    mutationResult(result, flags);
    return result;
  }
  catch (error) {
    if (error.exit !== EXIT.conflict) throw error;
    const revision = error.details?.revision ?? (await themeFacts(config)).revision;
    fail(`The theme changed since you read it (now revision ${revision}). Read it again with rokku theme values, then retry.`, EXIT.conflict);
  }
}

const SET_USAGE = "Usage: rokku theme set <key>=<value>... [--reset <key>,<key>] [--keep-overlay] [--name <name>] | --file <changes.json|-> [--keep-overlay] [--write-back] [--name <name>]";

function changesFrom(args) {
  return args.map(arg => {
    const at = arg.indexOf("=");
    if (at < 1) usage(SET_USAGE);
    const value = arg.slice(at + 1);
    try { return {key: arg.slice(0, at), value: JSON.parse(value)}; }
    catch { return {key: arg.slice(0, at), value}; }
  });
}

async function themeBody(config, args, flags) {
  if (!args.length && !flags.file && !flags.reset) usage(SET_USAGE);
  let changes = changesFrom(args), reset_keys = flags.reset?.split(",") ?? [];
  if (flags.file) {
    if (args.length || flags.reset) usage(SET_USAGE);
    const input = await requestBody(flags);
    if (!input || typeof input !== "object" || Array.isArray(input)) usage(SET_USAGE);
    changes = Array.isArray(input.changes) ? input.changes : Object.entries(input).map(([key, value]) => ({key, value}));
    reset_keys = input.reset_keys ?? [];
  }
  const facts = await themeFacts(config);
  // --keep-overlay keeps a background image's overlayOpacity as set instead of raising it for readability.
  return {...factsVersion(facts), expected_value_kinds_version: facts.value_kinds_version, changes, reset_keys,
    ...(flags["keep-overlay"] ? {keep_overlay_opacity: true} : {}),
    ...(flags.name !== undefined ? {name: flags.name} : {})};
}

async function setTheme(config, args, flags) {
  if (flags["write-back"] && (!flags.file || flags.file === "-")) usage("--write-back needs --file <changes.json>");
  const body = await themeBody(config, args, flags);
  const result = await mutate(config, "POST /v1/design-tokens/current/apply", body, flags);
  if (flags["write-back"]) await writeBack(config, flags.file, [...body.changes, ...result.readability_adjustments ?? []]);
}

// Writes the values the theme now has back into the changes file (readability repairs included, and
// keys the repairs changed), so setting the file again changes nothing.
async function writeBack(config, file, touched) {
  const {values} = await request(config, "GET /v1/design-tokens/current/values");
  const now = Object.assign({}, ...Object.values(values ?? {}));
  const input = JSON.parse(readFileSync(file, "utf8"));
  const keys = [...new Set(touched.map(entry => entry.key))].filter(key => key in now);
  const output = Array.isArray(input.changes)
    ? {...input, changes: keys.map(key => ({key, value: now[key]}))}
    : Object.fromEntries(keys.map(key => [key, now[key]]));
  writeFileSync(file, JSON.stringify(output, null, 2) + "\n");
  print(`  Wrote the theme's current values back to ${file}.`);
}

const PREVIEW_USAGE = "preview [home] [chat] [--creation <c>] [<key>=<value>... | --file f] [--keep-overlay] [--out <dir>]";
const PREVIEW_TIMEOUT = 300;
export const THEME_PREVIEW_RECORDS = {timeout: 5000, creationLimit: 9, maxBytes: 64 * 1024};
async function previewRecords(config, surfaces, artifactId, creations) {
  const ids = surfaces.includes("home")
    ? (await request(config, "GET /v1/home/layout")).items.filter(item => !item.shared).map(item => item.artifact_id) : [];
  if (artifactId) ids.unshift(artifactId);
  const byId = new Map(creations.map(creation => [creation.artifact_id, creation]));
  const entries = await Promise.all([...new Set(ids)].map(async artifact_id => {
    const creation = byId.get(artifact_id);
    if (!creation?.app_url) return;
    const signal = AbortSignal.timeout(THEME_PREVIEW_RECORDS.timeout), params = {artifact_id};
    try {
      const version = await request(config, "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/versions/{version}",
        {params: {...params, version: creation.latest_version}, signal});
      const collections = version.manifest?.data_collections;
      if (!collections?.length) return;
      requireSecure(creation.app_url);
      const records = await currentRecords(config, creation, collections, {signal});
      if (records && Buffer.byteLength(JSON.stringify(records)) <= THEME_PREVIEW_RECORDS.maxBytes) return [artifact_id, records];
    } catch { /* A card whose data is unavailable renders empty. */ }
  }));
  const records = Object.fromEntries(entries.filter(Boolean).slice(0, THEME_PREVIEW_RECORDS.creationLimit));
  return Object.keys(records).length ? records : undefined;
}

async function previewTheme(config, args, flags) {
  const surfaces = args.filter(arg => ["home", "chat"].includes(arg));
  const changes = args.filter(arg => !["home", "chat"].includes(arg));
  if (!surfaces.length && !flags.creation) surfaces.push("home", "chat");
  const creations = surfaces.includes("home") || flags.creation ? await listCreations(config) : [];
  const body = {surfaces,
    ...(flags.creation ? {artifact_id: (await findCreation(config, flags.creation, {items: creations})).artifact_id} : {}),
    ...(changes.length || flags.file || flags.reset ? {theme: await themeBody(config, changes, flags)} : {})};
  const records = await previewRecords(config, surfaces, body.artifact_id, creations);
  if (records) body.records = records;
  let render = await request(config, "POST /v1/theme-previews", {body});
  printReadability(render.repairs, render.warnings);
  if (render.state === "busy") fail("Another preview or check is still rendering; try again in a minute.", EXIT.unavailable);
  if (render.state === "unavailable") fail("Theme previews are not available right now.", EXIT.unavailable);
  const deadline = Date.now() + seconds(flags, "timeout", PREVIEW_TIMEOUT, 0) * 1000;
  const params = {render_id: render.render_id};
  while (render.state === "pending" && Date.now() < deadline) {
    await sleep(Math.min(RENDER_POLL.interval, deadline - Date.now()));
    if (Date.now() >= deadline) break;
    render = await request(config, "GET /v1/theme-previews/{render_id}", {params, timeout: deadline - Date.now()});
  }
  if (render.state === "pending") render.state = "timeout";
  if (["failed", "timeout"].includes(render.state)) fail(`The preview didn't finish (${render.state}).` +
    (render.notes?.length ? "\n" + render.notes.map(note => `  Note: ${note}`).join("\n") : ""), EXIT.unavailable);
  const dir = flags.out ?? `./rokku-theme-preview-${render.render_id.slice(0, 8)}/`;
  mkdirSync(dir, {recursive: true});
  print("Preview (nothing changed):");
  for (const shot of render.shots) {
    const {data} = await downloadContent(config, "GET /v1/theme-previews/{render_id}/shots/{surface}", {...params, surface: shot.surface});
    if (createHash("sha256").update(data).digest("hex") !== shot.sha256) fail("The preview didn't finish (failed).", EXIT.unavailable);
    const path = join(dir, `${shot.surface}.png`);
    writeFileSync(path, data);
    print(`  ${shot.surface}: ${path}`);
  }
  for (const note of render.notes ?? []) print(`  Note: ${note}`);
  if (render.state === "partial") print("Some views didn't render.");
}

async function generateTheme(config, flags) {
  if (!/^#[0-9a-fA-F]{6}$/.test(flags.accent ?? "") || !["pure", "warm", "cool", "tinted"].includes(flags.neutral) ||
    (flags.contrast && flags.contrast !== "high")) usage("Usage: rokku theme generate --accent <#RRGGBB> --neutral <pure|warm|cool|tinted> [--tinted-background] [--contrast high] [--name <name>]");
  const facts = await themeFacts(config);
  return mutate(config, "POST /v1/design-tokens/current/generate", {...factsVersion(facts), accent: flags.accent, neutral: flags.neutral,
    ...(flags["tinted-background"] ? {tinted_background: true} : {}), ...(flags.contrast ? {contrast: flags.contrast} : {}),
    ...(flags.name !== undefined ? {name: flags.name} : {})}, flags);
}

export async function uploadImage(config, file, bytes, mime) {
  const params = {agent_id: config.agent_id};
  const created = await request(config, "POST /v1/agents/{agent_id}/attachments", {params,
    body: {filename: basename(file), size_bytes: bytes.length, declared_mime_type: mime}});
  const attachment_id = created.attachment.attachment_id;
  let session = created.upload_session;
  const deadline = Date.now() + transferTimeout(bytes.length);
  while (session?.state === "pending") {
    if (Date.now() >= deadline) fail(`Upload failed: ${JSON.stringify(session)}`, EXIT.unavailable);
    await sleep(session.retry_after_seconds * 1000);
    session = (await request(config, "POST /v1/agents/{agent_id}/attachments/{attachment_id}/upload-session", {params: {...params, attachment_id}, body: {}})).upload_session;
  }
  while (session?.state === "available") {
    for (const grant of session.grants) {
      const response = await timed(grant.url, {method: grant.method, headers: Object.fromEntries(grant.headers.map(h => [h.name, h.value])),
        body: bytes.subarray(grant.offset_bytes, grant.offset_bytes + grant.size_bytes)}, transferTimeout(grant.size_bytes));
      if (!response.ok) fail(`Upload failed: HTTP ${response.status}`, EXIT.unavailable);
    }
    session = session.next_cursor ? (await request(config, "POST /v1/agents/{agent_id}/attachments/{attachment_id}/upload-session", {
      params: {...params, attachment_id}, body: {cursor: session.next_cursor}})).upload_session : null;
  }
  await request(config, "POST /v1/agents/{agent_id}/attachments/{attachment_id}/complete", {params: {...params, attachment_id}, body: {size_bytes: bytes.length}});
  let attachment;
  do {
    attachment = await request(config, "GET /v1/agents/{agent_id}/attachments/{attachment_id}", {params: {...params, attachment_id}});
    if (attachment.state === "failed") fail(`Upload failed: ${JSON.stringify(attachment.issue)}`);
    if (attachment.state !== "ready") await sleep(1000);
  } while (attachment.state !== "ready" && Date.now() < deadline);
  if (attachment.state !== "ready") fail(`Upload failed: ${JSON.stringify(attachment)}`, EXIT.unavailable);
  return attachment_id;
}

const added = asset => `Added "${asset.label}" to your theme images (${asset.id}, ${asset.width}×${asset.height}). Use its id as the image reference in values that accept an image (see rokku theme values <kind>).`;

const ASPECT_RATIOS = "1:1|3:4|4:3|2:3|3:2|9:16|16:9";
const GENERATE_USAGE = `Usage: rokku theme image generate <prompt> --kind subject|background [--label L] [--aspect-ratio ${ASPECT_RATIOS}] [--colors #RRGGBB,...]`;
const IMAGE_USAGE = `Usage: rokku theme image [list | add <file> [--label L] | generate <prompt> --kind subject|background [--label L] [--aspect-ratio ${ASPECT_RATIOS}] [--colors #RRGGBB,...] | remove <id>]`;

async function imageCommand(config, [verb = "list", ref, ...extra], flags) {
  if (verb === "generate") {
    const prompt = [ref, ...extra].filter(Boolean).join(" ");
    if (!prompt || !["subject", "background"].includes(flags.kind)) usage(GENERATE_USAGE);
    const body = {label: (flags.label ?? prompt).slice(0, 40), prompt, kind: flags.kind, aspect_ratio: flags["aspect-ratio"],
      exact_colors: flags.colors ? String(flags.colors).split(",").map(color => color.trim()) : undefined};
    // A worker generates the image (up to 90 s, after any queue); poll until it is done.
    let generation = await request(config, "POST /v1/theme-assets:generate", {body});
    const deadline = Date.now() + 240_000;
    while (["queued", "running"].includes(generation.state) && Date.now() < deadline) {
      await sleep(2000);
      generation = await request(config, "GET /v1/theme-assets/generations/{generation_id}", {params: {generation_id: generation.id}});
    }
    if (flags.raw) return print(generation);
    if (generation.state === "succeeded") return print(added(generation.asset));
    if (generation.state === "failed") fail(`The image could not be generated (${generation.failure}).`);
    fail("Rokku is still generating the image; it will appear in rokku theme image list when it is done.", EXIT.unavailable);
  }
  if (extra.length) usage(IMAGE_USAGE);
  if (verb === "list") {
    const assets = await request(config, "GET /v1/theme-assets");
    return print(flags.raw ? assets : table(assets, [["label", a => a.label], ["kind", a => a.kind], ["size", a => `${a.width}×${a.height}`],
      ["used_by", a => (a.used_by ?? []).join(", ")], ["id", a => a.id]]));
  }
  if (verb === "add") {
    if (!ref) usage("Usage: rokku theme image add <file> [--label L]");
    const ext = extname(ref).toLowerCase();
    if (![".svg", ".png", ".jpg", ".jpeg"].includes(ext)) usage("Usage: rokku theme image add <file> [--label L]");
    const label = flags.label ?? basename(ref).slice(0, -ext.length).slice(0, 40);
    const body = ext === ".svg" ? {label, svg: readFileSync(ref, "utf8")} :
      {label, attachment_id: await uploadImage(config, ref, readFileSync(ref), ext === ".png" ? "image/png" : "image/jpeg")};
    const asset = await request(config, "POST /v1/theme-assets", {body});
    return print(flags.raw ? asset : added(asset));
  }
  if (verb === "remove") {
    if (!ref) usage("Usage: rokku theme image remove <id>");
    const asset = (await request(config, "GET /v1/theme-assets")).find(item => item.id === ref);
    await confirm(flags, `Removing the image "${asset?.label ?? ref}" from your theme images`);
    await request(config, "DELETE /v1/theme-assets/{asset_id}", {params: {asset_id: ref}});
    return print(`Removed the image "${asset?.label ?? ref}".`);
  }
  usage(IMAGE_USAGE);
}

// The saved theme named ref (or with that id), or null when none is.
async function findSaved(config, ref) {
  if (!ref) usage("Name a saved theme (rokku theme list)");
  const themes = await everyPage(config, "GET /v1/design-token-themes", {limit: 100});
  const matches = themes.filter(theme => theme.theme_id === ref || theme.name.toLowerCase() === ref.toLowerCase());
  if (matches.length > 1) fail(`More than one saved theme is called "${ref}"; use its id: ${matches.map(theme => theme.theme_id).join(", ")}`);
  return {theme: matches[0] ?? null, themes};
}

async function savedTheme(config, ref) {
  const {theme, themes} = await findSaved(config, ref);
  if (!theme) fail(`No saved theme is called "${ref}". ${named(themes)}`);
  return theme;
}

const SHARE_USAGE = "Usage: rokku theme share <saved theme> [--images] [--price <credits>] | --off";
export const SHARE_POLL = {interval: 2000, timeout: 120_000};

function shareLine(share) {
  return `${share.code}  ${share.share_url ?? ""}`.trim() + (share.price_credits ? `  (${share.price_credits} credits)` : "  (free)") +
    (share.includes_images ? "  with images" : share.omits_images ? "  without your images" : "");
}

async function shareTheme(config, ref, flags) {
  const theme = await savedTheme(config, ref);
  const params = {theme_id: theme.theme_id};
  if (flags.off) {
    let share;
    try { share = await request(config, "GET /v1/design-token-themes/{theme_id}/share", {params}); }
    catch (error) { if (error.status === 404) return print(`"${theme.name}" has no live share link.`); throw error; }
    await request(config, "POST /v1/theme-shares/{code}/withdraw", {params: {code: share.code}});
    return print(`Stopped sharing "${theme.name}" (${share.code}). People who already added it keep their copy.`);
  }
  const price = flags.price === undefined ? undefined : Number(flags.price);
  if (price !== undefined && !(Number.isInteger(price) && price >= 0)) usage(SHARE_USAGE);
  const terms = flags.images || price !== undefined ? {include_images: Boolean(flags.images), price_credits: price ?? 0} : undefined;
  let share;
  try { share = await request(config, "POST /v1/design-token-themes/{theme_id}/share", {params, body: terms}); }
  catch (error) {
    if (error.details?.reason === "theme_already_shared")
      fail(`"${theme.name}" is already shared with other terms. Stop that link first: rokku theme share "${theme.name}" --off`, EXIT.conflict);
    throw error;
  }
  const deadline = Date.now() + SHARE_POLL.timeout;
  while (share.state === "preparing" && Date.now() < deadline) {
    await sleep(SHARE_POLL.interval);
    share = await request(config, "GET /v1/design-token-themes/{theme_id}/share", {params});
  }
  if (flags.raw) return print(share);
  if (share.state === "failed") fail(`Sharing "${theme.name}" failed. Try again later.`, EXIT.unavailable);
  if (share.state === "preparing") return print(`Still packing the images for ${share.code}; check again with: rokku theme shares`);
  return print(`Shared "${theme.name}": ${shareLine(share)}\nAnyone with the code can add it in the Rokku App, or with: rokku theme add ${share.code}`);
}

async function addSharedTheme(config, code) {
  if (!code) usage("Usage: rokku theme add <share code>");
  const shared = await request(config, "GET /v1/theme-shares/{code}", {params: {code}});
  if (shared.price_credits > 0) fail(`"${shared.name}" costs ${shared.price_credits} credits. Add it from chat in the Rokku App, where you can pay for it.`);
  if (!shared.compatible) fail(`"${shared.name}" needs a newer Rokku App. Update the App, then add it again.`);
  const key = randomUUID();
  for (let attempt = 0; ; attempt++) {
    try {
      const theme = await request(config, "POST /v1/theme-shares/{code}/add", {params: {code}, headers: {"Idempotency-Key": key}});
      return print(`Added "${theme.name}" to your saved themes. Switch to it with: rokku theme apply "${theme.name}"`);
    } catch (error) {
      // The theme's images are still being packed: ask again with the same key.
      if (error.status !== 503 || attempt >= 5) throw error;
      await sleep(SHARE_POLL.interval * (attempt + 1));
    }
  }
}

export const commands = {
  theme: {
    flags: ["timeout"],
    // rokku help theme <verb> and rokku theme <verb> --help print only that verb's line.
    verbs: {
      preview: `rokku theme ${PREVIEW_USAGE}`,
      values: "rokku theme values [<kind>...] [--raw]",
      set: SET_USAGE.replace("Usage: ", ""),
      generate: "rokku theme generate --accent #RRGGBB --neutral pure|warm|cool|tinted [--tinted-background] [--contrast high] [--name <name>]",
      image: IMAGE_USAGE.replace("Usage: ", ""),
      share: SHARE_USAGE.replace("Usage: ", ""),
      add: "rokku theme add <share code>",
    },
    usage: `rokku theme [${PREVIEW_USAGE} | show [--tokens] | values [<kind>...] | export [<file>] | list | save [<name>] | apply <saved theme | dot> | undo | reset | delete <theme> | set <key>=<value>... [--reset k1,k2] [--keep-overlay] [--name <name>] | --file f [--write-back] [--name <name>] | generate --accent #RRGGBB --neutral pure|warm|cool|tinted [--tinted-background] [--contrast high] [--name <name>] | image list|add <file> [--label L]|generate <prompt> --kind subject|background [--aspect-ratio R] [--colors #RRGGBB,...]|remove <id> | share <saved theme> [--images] [--price <credits>] | share <saved theme> --off | shares | add <share code>]`,
    async run(config, [verb = "show", ...args], flags) {
      const ref = args[0];
      if (verb === "values") {
        const result = await request(config, "GET /v1/design-tokens/current/values", {query: {value_kinds: args}});
        if (flags.raw) return print(result);
        if (args.length) return print({theme: result.theme, value_kinds: result.value_kinds,
          values: Object.fromEntries(Object.entries(result.values ?? {}).filter(([kind]) => args.includes(kind))),
          ...(result.unknown_value_kinds?.length ? {unknown_value_kinds: result.unknown_value_kinds} : {})});
        return print({theme: result.theme, values: result.values, edited: result.edited,
          semantic_colors: result.semantic_colors, theme_assets: result.theme_assets, capabilities: result.capabilities});
      }
      if (verb === "export") {
        // The keys the user changed, as a file rokku theme set --file takes back.
        const result = await request(config, "GET /v1/design-tokens/current/values");
        const now = Object.assign({}, ...Object.values(result.values ?? {}));
        const changes = (result.edited ?? []).filter(key => key in now).map(key => ({key, value: now[key]}));
        const text = JSON.stringify({changes}, null, 2) + "\n";
        if (!ref) return process.stdout.write(text);
        writeFileSync(ref, text);
        return print(`Wrote the ${changes.length} changed keys of ${await describe(config, await current(config))} to ${ref}. Set them again with: rokku theme set --file ${ref}`);
      }
      if (verb === "preview") return previewTheme(config, args, flags);
      if (verb === "set") return setTheme(config, args, flags);
      if (verb === "show" && flags.file) return setTheme(config, args, flags);
      if (verb === "generate") return generateTheme(config, flags);
      if (verb === "image") return imageCommand(config, args, flags);
      if (verb === "show") {
        if (flags.tokens) {
          const facts = await themeFacts(config);
          return flags.raw ? print(facts) : process.stdout.write(facts.text);
        }
        const now = await current(config);
        return print(flags.raw ? now : `Your Rokku uses ${await describe(config, now)}, updated ${when(now.updated_at)}.`);
      }
      if (verb === "list") {
        const themes = await everyPage(config, "GET /v1/design-token-themes", {limit: 100});
        if (flags.raw) return print(themes);
        const now = await current(config);
        return print(table(themes, [["name", t => t.name], ["in use", t => now.theme?.kind === "saved" && now.theme.id === t.theme_id
          ? now.theme.is_modified ? "yes, changed" : "yes" : ""], ["saved", t => when(t.created_at)], ["id", t => t.theme_id]]));
      }
      if (verb === "save") {
        const now = await current(config);
        const source = await sourceTheme(config, now);
        // An unchanged saved theme is already saved; only a new name makes a copy of it.
        if (!now.theme?.is_modified && source && (ref ?? source.name) === source.name) return print(`"${source.name}" is already saved.`);
        const name = ref ?? (now.theme?.is_modified ? now.theme.name ?? source?.name : undefined);
        if (!name) usage("This theme has no name yet. Name it: rokku theme save <name>");
        const saveBack = source?.name === name;
        let saved;
        try { saved = await request(config, "POST /v1/design-token-themes", {body: {name, expected_revision: now.revision}}); }
        catch (error) {
          // Names are unique. Older servers report a taken name as a version conflict, so check the list before saying so.
          if (error.exit !== EXIT.conflict || (error.details?.reason !== "name_taken" &&
            !(await everyPage(config, "GET /v1/design-token-themes", {limit: 100})).some(theme => theme.name === name))) throw error;
          fail(`Another saved theme is already called "${name}". Save under a new name, or delete that one first: rokku theme delete "${name}"`, EXIT.conflict);
        }
        return print(saveBack ? `Updated the saved theme "${saved.name}".` : `Saved the current theme as "${saved.name}".`);
      }
      if (verb === "apply" || verb === "switch") {
        const [{theme, themes}, now] = await Promise.all([findSaved(config, ref), current(config)]);
        if (theme) {
          await request(config, "POST /v1/design-token-themes/{theme_id}/apply", {params: {theme_id: theme.theme_id}, body: expected(now)});
          return print(`Switched to "${theme.name}". Undo with: rokku theme undo`);
        }
        // Not a saved theme: try a built-in one (the default dot) at its newest preset.
        try {
          await request(config, "POST /v1/design-tokens/current/builtin-themes/{builtin_id}/apply", {params: {builtin_id: ref.toLowerCase()}, body: expected(now)});
        } catch (error) {
          if (error.details?.reason === "not_found") fail(`No theme is called "${ref}". ${named(themes)}`);
          throw error;
        }
        const id = ref.toLowerCase();
        return print(`Switched to ${id === DEFAULT_BUILTIN ? `the default theme, ${id}` : `the built-in theme ${id}`}. Undo with: rokku theme undo`);
      }
      if (verb === "undo" || verb === "reset") {
        const route = verb === "undo" ? "POST /v1/design-tokens/current/undo" : "POST /v1/design-tokens/current/reset";
        const after = await request(config, route, {body: expected(await current(config))});
        // reset clears the user's edits and keeps the theme they are on.
        return print(verb === "undo" ? `Undone; your Rokku uses ${await describe(config, after)}.` : `Cleared your edits; your Rokku is still on ${await describe(config, after)}.`);
      }
      if (verb === "share") return shareTheme(config, ref, flags);
      if (verb === "add") return addSharedTheme(config, ref);
      if (verb === "shares") {
        const shares = await everyPage(config, "GET /v1/theme-shares", {limit: 50});
        if (flags.raw) return print(shares);
        return print(table(shares, [["name", s => s.name], ["code", s => s.code], ["state", s => s.taken_down ? "taken down" : s.withdrawn_at ? "stopped" : s.state],
          ["price", s => s.price_credits ? `${s.price_credits} credits` : "free"], ["images", s => s.includes_images ? "yes" : ""], ["shared", s => when(s.created_at)]]));
      }
      if (verb === "delete") {
        const theme = await savedTheme(config, ref);
        await confirm(flags, `Deleting the saved theme "${theme.name}"`);
        await request(config, "DELETE /v1/design-token-themes/{theme_id}", {params: {theme_id: theme.theme_id}});
        return print(`Deleted "${theme.name}".`);
      }
      usage(`Unknown theme verb "${verb}"`);
    },
  },
};
