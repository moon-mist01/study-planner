import assert from "node:assert/strict";
import test from "node:test";
import { getDurationSeconds } from "../modules/study-time.js";

test("converts hour, minute, and second inputs to seconds", () => {
  assert.equal(getDurationSeconds(2, 15), 8_100);
  assert.equal(getDurationSeconds(2, 15, 30), 8_130);
});

test("rejects invalid time components and unsafe totals", () => {
  assert.equal(getDurationSeconds(-1, 0), null);
  assert.equal(getDurationSeconds(1, 60), null);
  assert.equal(getDurationSeconds(1, 0, 60), null);
  assert.equal(getDurationSeconds(1.5, 0), null);
  assert.equal(getDurationSeconds(Number.MAX_SAFE_INTEGER, 0), null);
});
