import assert from "node:assert/strict";
import test from "node:test";
import { UpdateReminderPreferencesBody } from "./generated/api";

test("reminder preferences body rejects unknown properties", () => {
  assert.equal(UpdateReminderPreferencesBody.safeParse({ cadence: "WEEKLY" }).success, true);
  assert.equal(UpdateReminderPreferencesBody.safeParse({ cadence: "WEEKLY", unknown: true }).success, false);
});
