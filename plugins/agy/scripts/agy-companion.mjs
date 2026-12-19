#!/usr/bin/env node
// Runs one Antigravity CLI (agy) turn for the Claude Code plugin and prints the answer.
// The turn runs in a detached worker, so it can outlast the 10-minute limit of one Claude Code Bash call.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(import.meta.url);
const USAGE = `Usage:
  agy-companion.mjs task [--write] [--resume] [--model <neon|carbon|hydrogen|helium|id>] [--effort <level>] [--timeout <duration>] [--max-wait <seconds>] [prompt...]
  agy-companion.mjs wait [--max-wait <seconds>] <job>
  agy-companion.mjs cancel [<job>]
The prompt is read from stdin when no prompt words are given.
Without --write agy works in a disposable copy of the repository, so it cannot change your files.
task and wait return after --max-wait seconds (default 540) even when agy is still working; wait picks the job up again.`;

const VALUE_FLAGS = new Set(["--model", "--effort", "--timeout", "--max-wait"]);
// Windows caps a command line at 32,767 characters; longer prompts go through a file.
const LONG_PROMPT = 20000;
// The worker has no console, so on Windows every console program it starts would open its own window without this.
const HIDDEN = { windowsHide: true };
const DEFAULT_MAX_WAIT = 540;
const COPY_PREFIX = "agy-readonly-";
const JOB_PREFIX = "agy-job-";
const KEEP_RESULTS_DAYS = 7;
export const RUNNING_MARK = "agy-job-running";
const READ_ONLY_NOTE =
  "[agy plugin] You are in a disposable copy of the repository; it includes the uncommitted changes. " +
  "Nothing you change here is kept, so do not fix things by editing: put every finding, suggested diff " +
  "and conclusion in your final answer.\n\n";

// Short names for --model. agy takes a family id plus a separate --effort; any other value passes through unchanged.
const MODEL_ALIASES = new Map([
  ["neon", "gemini-4-neon"],
  ["carbon", "gemini-4-carbon"],
  ["hydrogen", "gemini-4-hydrogen"],
  ["helium", "gemini-helium"],
]);

export function resolveModel(model) {
  return MODEL_ALIASES.get(model.toLowerCase()) ?? model;
}

export function parseArgs(argv) {
  const opts = { write: false, resume: false, model: null, effort: null, timeout: null, maxWait: null, words: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (opts.words.length) {
      opts.words.push(arg); // after the first prompt word everything is prompt text
      continue;
    }
    if (arg === "--") {
      opts.words.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--write") opts.write = true;
    else if (arg === "--read-only") opts.write = false;
    else if (arg === "--resume") opts.resume = true;
    else if (arg === "--fresh") opts.resume = false;
    else if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      opts[arg === "--max-wait" ? "maxWait" : arg.slice(2)] = value;
    } else if (arg.startsWith("--")) throw new Error(`Unknown flag ${arg}`);
    else opts.words.push(arg);
  }
  return opts;
}

// agy prints warnings around its JSON result, so take the last line that parses as one.
export function extractResult(stdout) {
  for (const line of stdout.split(/\r?\n/).reverse()) {
    const text = line.trim();
    if (!text.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && "response" in parsed) return parsed;
    } catch {
      // not the result line
    }
  }
  return null;
}

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, ...HIDDEN });
  if (result.status === 0) return result.stdout;
  if (allowFail) return null;
  throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function removeCopy(tmp) {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}

// A run that was killed could not clean up; its owner file names a process that is gone.
function removeStaleCopies() {
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith(COPY_PREFIX)) continue;
    const tmp = path.join(os.tmpdir(), name);
    const owner = readJson(path.join(tmp, "owner.json"));
    if (owner && !isAlive(owner.pid)) removeCopy(tmp);
  }
}

function makeDisposableCopy(top) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), COPY_PREFIX));
  fs.writeFileSync(path.join(tmp, "owner.json"), JSON.stringify({ pid: process.pid }));
  const copy = path.join(tmp, "repo");
  // A clone, not a worktree: agy's sandbox cannot read a git directory outside its workspace.
  git(top, ["clone", "--quiet", "--local", top, copy]);
  git(copy, ["remote", "remove", "origin"]);
  // Same branch, tag and remote-tracking names as the real repository, so `main...HEAD` and `origin/main` mean the same there.
  git(copy, ["fetch", "--quiet", "--update-head-ok", top, "+refs/heads/*:refs/heads/*", "+refs/remotes/*:refs/remotes/*", "+refs/tags/*:refs/tags/*"]);
  // Mirror uncommitted work by copying files; a patch can fail on line endings.
  const entries = git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const paths = [entry.slice(3)];
    if (/[RC]/.test(entry.slice(0, 2))) paths.push(entries[++i]); // a rename also lists the old path
    for (const file of paths) {
      const from = path.join(top, file);
      const to = path.join(copy, file);
      if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true });
      else fs.rmSync(to, { recursive: true, force: true });
    }
  }
  return { tmp, copy };
}

function statePath(cwd) {
  const gitDir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { allowFail: true });
  if (gitDir) return path.join(gitDir.trim(), "agy-companion.json");
  const key = createHash("sha1").update(cwd).digest("hex").slice(0, 16);
  return path.join(os.tmpdir(), `agy-companion-${key}.json`);
}

// Per-folder memory: the last conversation (for --resume) and the last job (for cancel).
function updateState(cwd, patch) {
  const file = statePath(cwd);
  fs.writeFileSync(file, JSON.stringify({ ...readJson(file), ...patch }));
}

function runAgy(args, cwd, onChild) {
  return new Promise((resolve) => {
    const child = spawn("agy", args, { cwd, stdio: ["ignore", "pipe", "pipe"], ...HIDDEN });
    onChild(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => resolve({ error, stdout, stderr }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

// The whole agy turn; runs inside the worker, and what it prints becomes the job's output.
async function runTask(opts, task) {
  const cwd = process.cwd();
  let conversation = null;
  if (opts.resume) {
    conversation = readJson(statePath(cwd))?.conversationId;
    if (!conversation) {
      console.error("No earlier agy conversation is recorded for this folder; run without --resume.");
      return 1;
    }
  }

  let runCwd = cwd;
  let cleanup = () => {};
  if (!opts.write) {
    const top = git(cwd, ["rev-parse", "--show-toplevel"], { allowFail: true })?.trim();
    if (!top) {
      console.error("Read-only mode needs a git repository, because agy has no read-only mode of its own. Pass --write to let agy work in this folder.");
      return 1;
    }
    removeStaleCopies();
    const { tmp, copy } = makeDisposableCopy(top);
    cleanup = () => removeCopy(tmp);
    const inCopy = path.join(copy, path.relative(top, cwd));
    runCwd = fs.existsSync(inCopy) ? inCopy : copy;
  }

  let promptDir = null;
  let child = null;
  const finish = () => {
    if (promptDir) fs.rmSync(promptDir, { recursive: true, force: true });
    cleanup();
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      child?.kill();
      finish();
      process.exit(130);
    });
  }

  try {
    let prompt = (opts.write ? "" : READ_ONLY_NOTE) + task;
    if (prompt.length > LONG_PROMPT) {
      promptDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-prompt-"));
      const file = path.join(promptDir, "prompt.md");
      fs.writeFileSync(file, prompt);
      prompt = `Read the file ${file} and do exactly what it says.`;
    }

    const args = ["--mode", "auto", "--output-format", "json"];
    if (opts.model) args.push("--model", resolveModel(opts.model));
    if (opts.effort) args.push("--effort", opts.effort);
    if (opts.timeout) args.push("--print-timeout", opts.timeout);
    if (conversation) args.push("--conversation", conversation);
    args.push("--print", prompt);

    const started = Date.now();
    const run = await runAgy(args, runCwd, (spawned) => (child = spawned));
    if (run.error) {
      console.error(
        run.error.code === "ENOENT"
          ? "The agy command was not found. Install the Antigravity CLI and sign in with `agy login`."
          : `Could not start agy: ${run.error.message}`,
      );
      return 1;
    }

    const result = extractResult(run.stdout);
    if (!result) {
      console.error(`agy returned no result (exit code ${run.code}).\n${run.stderr}${run.stdout}`.trim());
      return 1;
    }
    if (result.conversation_id) updateState(cwd, { conversationId: result.conversation_id });

    const seconds = Math.round((Date.now() - started) / 1000);
    const mode = opts.write ? "write" : "read-only copy";
    const answer = (result.response || "").trim();
    if (answer) console.log(answer);
    if (result.error) console.log(`agy error: ${result.error}`); // e.g. an unknown --model, with agy's list of valid ones
    if (!answer && !result.error) console.log("(agy gave an empty answer)");
    console.log(`\n---\nagy · ${result.status} · ${mode} · ${seconds}s · conversation ${result.conversation_id ?? "unknown"}`);
    if (result.denied_actions?.length) {
      const names = result.denied_actions.map((denied) => denied.display_name || denied.action).join(", ");
      console.log(`agy refused to run: ${names}\n${run.stderr.trim()}`);
    }
    return result.status === "SUCCESS" ? 0 : 1;
  } finally {
    finish();
  }
}

function jobDir(id) {
  if (!/^agy-job-[A-Za-z0-9_-]+$/.test(id ?? "")) throw new Error(`Not an agy job id: ${id}`);
  return path.join(os.tmpdir(), id);
}

// A finished job keeps its output, so a caller that was cut off while waiting can ask for it again; old ones are swept here.
function removeOldJobs() {
  const cutoff = Date.now() - KEEP_RESULTS_DAYS * 24 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith(JOB_PREFIX)) continue;
    const dir = path.join(os.tmpdir(), name);
    const job = readJson(path.join(dir, "job.json"));
    if (job && job.started < cutoff) fs.rmSync(dir, { recursive: true, force: true });
  }
}

function startJob(opts, task) {
  removeOldJobs();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), JOB_PREFIX));
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ opts, task, started: Date.now() }));
  const out = fs.openSync(path.join(dir, "out.txt"), "a");
  const worker = spawn(process.execPath, [SCRIPT, "_worker", dir], { detached: true, stdio: ["ignore", out, out], ...HIDDEN });
  fs.writeFileSync(path.join(dir, "pid"), String(worker.pid));
  worker.unref();
  fs.closeSync(out);
  return path.basename(dir);
}

async function runWorker(dir) {
  const { opts, task } = readJson(path.join(dir, "job.json"));
  let code = 1;
  try {
    code = await runTask(opts, task);
  } catch (error) {
    console.error(error.message);
  }
  fs.writeFileSync(path.join(dir, "done.json"), JSON.stringify({ code }));
  return code;
}

function maxWaitSeconds(value) {
  if (value === null) return DEFAULT_MAX_WAIT;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`--max-wait needs a number of seconds, got ${value}`);
  return seconds;
}

async function waitForJob(id, maxWait) {
  const dir = jobDir(id);
  const pid = Number(readJson(path.join(dir, "pid")));
  if (!pid) {
    console.error(`No agy job ${id}. Results are kept for ${KEEP_RESULTS_DAYS} days.`);
    return 1;
  }
  const deadline = Date.now() + maxWait * 1000;
  for (;;) {
    const alive = isAlive(pid); // checked before done.json, so a worker that finishes in between still counts
    const done = readJson(path.join(dir, "done.json"));
    if (done || !alive) {
      process.stdout.write(fs.readFileSync(path.join(dir, "out.txt"), "utf8"));
      if (!done) console.error("The agy job stopped without a result.");
      return done ? done.code : 1;
    }
    if (Date.now() >= deadline) {
      const minutes = Math.round((Date.now() - readJson(path.join(dir, "job.json")).started) / 60000);
      console.log(`${RUNNING_MARK} ${id} · agy is still working (${minutes} min so far). Keep waiting with: node "${SCRIPT}" wait ${id}`);
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

function cancelJob(id) {
  const dir = jobDir(id);
  const pid = Number(readJson(path.join(dir, "pid")));
  if (!pid || !isAlive(pid)) {
    console.log(`agy job ${id} is not running.`);
    return 0;
  }
  // The worker is detached, so it leads its own process tree (Windows) or group (elsewhere); agy runs inside it.
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], HIDDEN);
  else process.kill(-pid, "SIGTERM");
  fs.rmSync(dir, { recursive: true, force: true });
  removeStaleCopies();
  console.log(`Stopped agy job ${id}. Files it had already changed stay as they are.`);
  return 0;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "_worker") return runWorker(rest[0]);

  if (command === "task") {
    const opts = parseArgs(rest);
    const maxWait = maxWaitSeconds(opts.maxWait);
    const stdin = opts.words.length || process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8");
    const task = (opts.words.join(" ") || stdin).trim();
    if (!task) {
      console.error(`No prompt given.\n${USAGE}`);
      return 2;
    }
    const id = startJob(opts, task);
    updateState(process.cwd(), { job: id });
    return waitForJob(id, maxWait);
  }

  if (command === "wait") {
    const opts = parseArgs(rest);
    return waitForJob(opts.words[0], maxWaitSeconds(opts.maxWait));
  }

  if (command === "cancel") {
    const id = rest[0] || readJson(statePath(process.cwd()))?.job;
    if (!id) {
      console.log("No agy job is recorded for this folder.");
      return 0;
    }
    return cancelJob(id);
  }

  console.error(USAGE);
  return 2;
}

if (process.argv[1] && SCRIPT === path.resolve(process.argv[1])) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
