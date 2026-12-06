// The current avatar, candidate generation, selection and picture uploads.
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from "node:fs";
import {basename, extname, join} from "node:path";
import {EXIT, fail, usage, request, print, seconds, sleep} from "../core.mjs";
import {uploadImage} from "./themes.mjs";
import {imageFiles} from "./ask.mjs";
import {downloadContent} from "../source.mjs";
import {readPng, writePng} from "../png.mjs";

const USAGE = 'rokku avatar [show [--save <dir>] | generate [<description>] [--image <file>] [--count 1-3] [--out <dir>] | use <candidate_id> | use --describe "<description>" [--image <file>] | upload <folder | picture.png> [--name <name>] [--style illustration|pixel|grid] | wait <task_id> [--timeout S]]';
export const AVATAR_HELP = `Making an avatar takes a few minutes and uses the user's Rokku credits. upload publishes pictures you already have, at once and for free. Give it either:
- a folder, as rokku avatar show --save writes it: base.png plus the strips idle.png, thinking.png, working.png and blocked.png (6 frames each) and hello.png (4 frames), frames 288×288 side by side; or
- one 288×288 picture, used for every frame.
Every picture is an RGBA PNG with a transparent background, leaving 8 px clear at the top and 6 px at each side.
--style says how the App scales the frames: illustration (the default) smooths them, pixel and grid keep hard pixel edges; it doesn't redraw anything. --name is stored with the avatar's files and doesn't rename Rokku.
To go back to the default look, ask Rokku with rokku ask.`;
const UPLOAD_USAGE = "Usage: rokku avatar upload <folder | picture.png> [--name <name>] [--style illustration|pixel|grid]";
const USE_USAGE = 'Usage: rokku avatar use <candidate_id> | use --describe "<description>" [--image <file>]';
const GENERATE_USAGE = 'Describe the avatar, add --image <file>, or both: rokku avatar generate "<description>" [--image <file>]';
const REFERENCE_ERROR = "Rokku couldn't use that picture as a reference. Use a PNG, JPEG or WebP file up to 16 MB.";
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];
const EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif"};
const ASSETS = ["base", "idle", "thinking", "working", "blocked", "hello"];
const FRAMES = {idle: 6, thinking: 6, working: 6, blocked: 6, hello: 4};
const FRAME_SIZE = 288;
const MARGINS = {top: 8, side: 6};
const STYLES = ["illustration", "pixel", "grid"];
const IMAGE_LIMIT = 16 * 2**20;
const TOO_LARGE = "The pictures add up to more than 16 MB; make them smaller.";
const transparentBackground = file => `${file} needs a transparent background: its four corners must be fully transparent.`;
const DEFAULT_COUNT = 3;
const POLL = {interval: 5000, timeout: 900};
const ERRORS = {
  credit_exhausted: "Not enough Rokku credits left to make an avatar; nothing changed.",
  avatar_task_running: "Rokku is already working on an avatar. Wait for that one to finish, then try again.",
  avatar_candidate_unavailable: "That candidate can't be used. Pick one from your latest rokku avatar generate, or generate new ones.",
  avatar_reference_unavailable: REFERENCE_ERROR,
  avatar_reference_invalid: REFERENCE_ERROR,
  avatar_states_incomplete: "Rokku needs all five strips: idle, thinking, working, blocked and hello.",
  avatar_state_strip_invalid: details => `${details.asset}.png must be an RGBA PNG strip of 288×288 frames: 1728×288 for idle, thinking, working and blocked, 1152×288 for hello.`,
  avatar_base_not_transparent: transparentBackground("base.png"),
  avatar_image_invalid: details => `Rokku couldn't read ${details.asset}.png as a PNG, or it has too many pixels.`,
  payload_too_large: TOO_LARGE,
};

function checkMargins({width, height, pixels}, file, frames) {
  const frameWidth = frames ? FRAME_SIZE : width;
  for (let frame = 0; frame < (frames ?? 1); frame++) {
    for (let y = 0; y < height; y++) for (let x = 0; x < frameWidth; x++) {
      if ((y < MARGINS.top || x < MARGINS.side || x >= frameWidth - MARGINS.side) && pixels[(y * width + frame * frameWidth + x) * 4 + 3] !== 0)
        usage(`${file}${frames ? `, frame ${frame + 1}` : ""}: keep the top 8 px and 6 px at each side fully transparent (half-body framing).`);
    }
  }
}

function uploadPictures(input, flags) {
  if (!input || (flags.style !== undefined && !STYLES.includes(flags.style))) usage(UPLOAD_USAGE);
  let folder;
  try { folder = statSync(input).isDirectory(); } catch { usage(UPLOAD_USAGE); }
  if (!folder && extname(input).toLowerCase() !== ".png") usage(UPLOAD_USAGE);
  if (folder) {
    const missing = ASSETS.map(asset => `${asset}.png`).filter(file => !existsSync(join(input, file)));
    if (missing.length) usage(`${input} needs base.png, idle.png, thinking.png, working.png, blocked.png and hello.png. Missing: ${missing.join(", ")}.`);
  }
  const images = {};
  for (const asset of folder ? ASSETS : ["base"]) {
    const file = folder ? join(input, `${asset}.png`) : input;
    let image;
    try { images[asset] = readFileSync(file); image = readPng(images[asset]); }
    catch { usage(`${file} must be an RGBA PNG (8 bits per channel, not interlaced).`); }
    const frames = FRAMES[asset];
    if (!folder && (image.width !== FRAME_SIZE || image.height !== FRAME_SIZE)) usage(`${file} must be 288×288 to be used for every frame.`);
    if (frames && (image.width !== frames * FRAME_SIZE || image.height !== FRAME_SIZE))
      usage(`${file} must be ${frames * FRAME_SIZE}×288: ${frames} frames of 288×288 side by side.`);
    if (asset === "base") {
      const {width, height, pixels} = image;
      if ([0, width - 1, (height - 1) * width, height * width - 1].some(index => pixels[index * 4 + 3] !== 0))
        usage(transparentBackground(folder ? "base.png" : basename(input)));
    }
    checkMargins(image, file, frames);
    if (!folder) for (const [state, count] of Object.entries(FRAMES)) {
      const width = FRAME_SIZE * count, pixels = Buffer.alloc(width * FRAME_SIZE * 4);
      for (let y = 0; y < FRAME_SIZE; y++) for (let frame = 0; frame < count; frame++)
        image.pixels.copy(pixels, (y * width + frame * FRAME_SIZE) * 4, y * FRAME_SIZE * 4, (y + 1) * FRAME_SIZE * 4);
      images[state] = writePng({width, height: FRAME_SIZE, pixels});
    }
  }
  if (Object.values(images).reduce((total, bytes) => total + bytes.length, 0) > IMAGE_LIMIT) usage(TOO_LARGE);
  return {base: images.base.toString("base64"), states: Object.fromEntries(Object.keys(FRAMES).map(state => [state, images[state].toString("base64")])),
    ...(flags.name !== undefined ? {name: flags.name} : {}), ...(flags.style !== undefined ? {style: flags.style} : {})};
}

async function save(config, route, params, dir, name) {
  const {data, mime} = await downloadContent(config, route, params);
  mkdirSync(dir, {recursive: true});
  const path = join(dir, `${name}.${EXTENSIONS[mime]}`);
  writeFileSync(path, data);
  return path;
}

async function finished(config, task, flags, count, before) {
  if (task.operation === "select") return print(task.avatar_version === before
    ? `That candidate is already Rokku's avatar (version ${before}); nothing changed.`
    : `Rokku's new avatar is live (version ${task.avatar_version}). Rokku sees it from its next reply.`);
  if (!task.candidates.length) fail("None of the candidates passed Rokku's checks; nothing changed. Try again, perhaps with a different description or picture.");
  const dir = flags.out ?? `./rokku-avatar-${task.task_id.slice(0, 8)}/`;
  const paths = [];
  for (const [index, candidate] of task.candidates.entries()) paths.push(await save(config,
    "GET /v1/agents/{agent_id}/attachments/{attachment_id}/content", {attachment_id: candidate.attachment_id}, dir, `candidate-${index + 1}`));
  if (count !== undefined && task.candidates.length < count) print(`Only ${task.candidates.length} of ${count} candidates passed Rokku's checks.`);
  print("Candidates:");
  task.candidates.forEach((candidate, index) => print(`  ${index + 1}. ${paths[index]}  (use it: rokku avatar use ${candidate.candidate_id})`));
  print("Nothing changes until you pick one.");
}

async function wait(config, task, flags, count, before) {
  const deadline = Date.now() + seconds(flags, "timeout", POLL.timeout, 0) * 1000;
  while (["queued", "running", "waiting"].includes(task.state)) {
    if (Date.now() >= deadline) {
      print(`Still working on it. Check again with: rokku avatar wait ${task.task_id}  (cancel with: rokku task cancel ${task.task_id})`);
      process.exitCode = EXIT.notYet;
      return;
    }
    await sleep(Math.min(POLL.interval, deadline - Date.now()));
    if (Date.now() >= deadline) continue;
    task = await request(config, "GET /v1/agents/{agent_id}/avatar/tasks/{task_id}", {params: {task_id: task.task_id}, timeout: deadline - Date.now()});
  }
  if (task.state === "failed") fail((task.failure?.reason ? `The avatar task failed: ${task.failure.reason}.` : "The avatar task failed.") +
    (task.failure?.failed_states?.length ? ` Could not make: ${task.failure.failed_states.join(", ")}.` : ""));
  if (task.state === "cancelled") fail("The avatar task was cancelled.");
  return finished(config, task, flags, count, before);
}

export const commands = {
  avatar: {
    usage: USAGE,
    async run(config, [verb = "show", ...args], flags) {
      try {
        if (verb === "upload") {
          const task = await request(config, "POST /v1/agents/{agent_id}/avatar/uploads", {body: uploadPictures(args[0], flags)});
          return print(`Rokku's new avatar is live (version ${task.avatar_version}); no credits used. Rokku sees it from its next reply.`);
        }
        if (verb === "show") {
          const {avatar} = await request(config, "GET /v1/agents/{agent_id}/avatar");
          if (flags.raw) return print(avatar);
          if (avatar.source === "builtin") return print(flags.save ? "Rokku uses its default look; there are no pictures to save." : "Rokku uses its default look.");
          print(`Rokku's avatar is version ${avatar.version}. Its pictures: base, idle, thinking, working, blocked, hello.`);
          if (flags.save) for (const asset of ASSETS) print(`  ${asset}: ${await save(config,
            "GET /v1/agents/{agent_id}/avatar/content/{version}/{asset}", {version: avatar.version, asset}, flags.save, asset)}`);
          return;
        }
        if (verb === "wait") {
          if (!args[0]) usage(USAGE);
          return await wait(config, await request(config, "GET /v1/agents/{agent_id}/avatar/tasks/{task_id}", {params: {task_id: args[0]}}), flags);
        }
        if (verb !== "generate" && verb !== "use") usage(USAGE);
        const description = verb === "generate" ? args.join(" ") : flags.describe;
        if (verb === "generate" && !description && !flags.image?.length) usage(GENERATE_USAGE);
        if (verb === "use" && !args[0] && !description) usage(USE_USAGE);
        const count = flags.count === undefined ? undefined : Number(flags.count);
        if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > DEFAULT_COUNT)) usage("--count is 1, 2 or 3");
        if (verb === "use" && args[0] && (description || flags.image)) usage(USE_USAGE);
        if (flags.image?.length > 1) usage(verb === "generate" ? GENERATE_USAGE : USE_USAGE);
        const [image] = imageFiles(flags.image, {extensions: IMAGE_EXTENSIONS, limit: IMAGE_LIMIT, invalid: () => REFERENCE_ERROR});
        const reference = image ? await uploadImage(config, image.file, image.bytes, image.mime) : undefined;
        const body = {operation: verb === "generate" ? "generate" : "select",
          ...(description ? {description} : {}), ...(reference ? {reference_attachment_id: reference} : {}),
          ...(verb === "use" && args[0] ? {candidate_id: args[0]} : {}),
          ...(verb === "generate" && count !== undefined ? {candidate_count: count} : {})};
        print(verb === "generate" ? `Making ${count ?? DEFAULT_COUNT} avatar ${count === 1 ? "candidate" : "candidates"}; this takes a few minutes and uses Rokku credits.` : args[0]
          ? "Making that candidate Rokku's avatar. If it hasn't been Rokku's avatar before, animating it takes a few minutes and uses Rokku credits."
          : "Making Rokku's new avatar; this takes a few minutes and uses Rokku credits.");
        // Picking a candidate that is already the avatar changes nothing; the version before tells the two apart.
        const before = verb === "use" && args[0] ? (await request(config, "GET /v1/agents/{agent_id}/avatar")).avatar.version : undefined;
        const task = await request(config, "POST /v1/agents/{agent_id}/avatar/tasks", {body});
        print(`Task ${task.task_id} started. Stopping this command won't stop the task; to cancel it, run: rokku task cancel ${task.task_id}`);
        return await wait(config, task, flags, verb === "generate" ? count ?? DEFAULT_COUNT : undefined, before);
      } catch (error) {
        if (verb === "upload" && error.status === 413) fail(TOO_LARGE);
        const message = ERRORS[error.details?.reason];
        if (message) fail(typeof message === "function" ? message(error.details) : message);
        throw error;
      }
    },
  },
};
