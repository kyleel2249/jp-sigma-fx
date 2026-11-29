import test from "node:test";
import assert from "node:assert/strict";
import { MAX_TEXT, tagsFromColumn, tagsToColumn, validateJournal } from "./journal.js";

test("accepts a full entry and normalises it", () => {
  const r = validateJournal({ notes: "  Broke range  ", lessons: "Wait for retest", rating: 4, tags: ["Breakout", "breakout", " FOMO "] });
  assert.deepEqual(r, { ok: true, value: { notes: "Broke range", lessons: "Wait for retest", rating: 4, tags: ["breakout", "fomo"] } });
});
test("everything is optional", () => {
  assert.deepEqual(validateJournal({}), { ok: true, value: { notes: "", lessons: "", rating: null, tags: [] } });
  assert.deepEqual(validateJournal({ rating: null, tags: null }), { ok: true, value: { notes: "", lessons: "", rating: null, tags: [] } });
});
test("rejects bad shapes and over-long text", () => {
  for (const bad of [null, "x", [], { notes: 5 }, { notes: "x".repeat(MAX_TEXT + 1) }, { lessons: "y".repeat(MAX_TEXT + 1) }, { rating: 0 }, { rating: 6 }, { rating: 2.5 }, { rating: "3" },
    { tags: "a" }, { tags: ["a", "b", "c", "d", "e", "f"] }, { tags: ["bad;tag"] }, { tags: [""] }, { tags: ["x".repeat(21)] }]) {
    assert.equal(validateJournal(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(validateJournal({ notes: "x".repeat(MAX_TEXT) }).ok, true);
});
test("tag column round-trip", () => {
  assert.equal(tagsToColumn(["a", "b"]), "a,b");
  assert.deepEqual(tagsFromColumn("a,b"), ["a", "b"]);
  assert.deepEqual(tagsFromColumn(""), []);
  assert.deepEqual(tagsFromColumn(null), []);
});
