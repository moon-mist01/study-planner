import assert from "node:assert/strict";
import test from "node:test";
import { isValidAnalyticsDate } from "../modules/analytics.js";

test("accepts valid calendar dates for analytics", () => {
  assert.equal(isValidAnalyticsDate("2024-02-29"), true);
  assert.equal(isValidAnalyticsDate("2026-12-05"), true);
});

test("rejects malformed, impossible, and injected analytics dates", () => {
  assert.equal(isValidAnalyticsDate("2025-02-29"), false);
  assert.equal(isValidAnalyticsDate("2026-13-01"), false);
  assert.equal(isValidAnalyticsDate("2026-12-00"), false);
  assert.equal(isValidAnalyticsDate('2026-12-05" onload="alert(1)'), false);
  assert.equal(isValidAnalyticsDate(null), false);
});
