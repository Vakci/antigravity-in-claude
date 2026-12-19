import assert from "node:assert/strict";
import test from "node:test";
import { extractResult, parseArgs, resolveModel } from "./agy-companion.mjs";

test("flags before the prompt are options, everything after the first word is prompt", () => {
  const opts = parseArgs(["--write", "--model", "m1", "explain", "what", "--model", "and", "--weird", "do"]);
  assert.equal(opts.write, true);
  assert.equal(opts.model, "m1");
  assert.deepEqual(opts.words, ["explain", "what", "--model", "and", "--weird", "do"]);
});

test("read-only and fresh are the defaults, and the later flag wins", () => {
  assert.deepEqual(parseArgs([]), { write: false, resume: false, model: null, effort: null, timeout: null, maxWait: null, words: [] });
  assert.equal(parseArgs(["--write", "--read-only"]).write, false);
  assert.equal(parseArgs(["--resume", "--fresh"]).resume, false);
  assert.equal(parseArgs(["--max-wait", "5", "job"]).maxWait, "5");
});

test("an unknown flag or a missing value is an error", () => {
  assert.throws(() => parseArgs(["--nope"]), /Unknown flag/);
  assert.throws(() => parseArgs(["--model"]), /needs a value/);
});

test("-- ends the options", () => {
  assert.deepEqual(parseArgs(["--", "--write"]).words, ["--write"]);
});

test("the result is the last JSON line, past agy's warnings", () => {
  const stdout = 'jetski: no output produced\n{"note":"x"}\n{"conversation_id":"c1","status":"SUCCESS","response":"hi\\n"}\n';
  assert.equal(extractResult(stdout).conversation_id, "c1");
  assert.equal(extractResult("nothing here"), null);
});

test("short model names map to agy family ids, anything else passes through", () => {
  assert.equal(resolveModel("neon"), "gemini-4-neon");
  assert.equal(resolveModel("Helium"), "gemini-helium");
  assert.equal(resolveModel("gemini-4-neon-low"), "gemini-4-neon-low");
  assert.equal(resolveModel("constructor"), "constructor");
});
