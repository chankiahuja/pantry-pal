import assert from "node:assert/strict";
import test from "node:test";
import {
  UpdateReminderPreferencesBody,
  reminderPreferencesUpdateIsValidAgainst,
} from "./generated/api";

test("reminder preferences body validates partial updates", () => {
  assert.equal(UpdateReminderPreferencesBody.safeParse({}).success, false);
  assert.equal(UpdateReminderPreferencesBody.safeParse({ cadence: "WEEKLY" }).success, true);
  assert.equal(UpdateReminderPreferencesBody.safeParse({ cadence: "WEEKLY", unknown: true }).success, false);
  assert.equal(UpdateReminderPreferencesBody.safeParse({ cadence: "DAILY" }).success, false);
  assert.equal(UpdateReminderPreferencesBody.safeParse({
    emailEnabled: true,
    lowStockEnabled: false,
    expiryEnabled: false,
  }).success, false);
});

test("merged reminder preferences validation uses persisted values", () => {
  assert.equal(reminderPreferencesUpdateIsValidAgainst(
    { emailEnabled: true },
    { emailEnabled: false, lowStockEnabled: true, expiryEnabled: true },
  ), true);
  assert.equal(reminderPreferencesUpdateIsValidAgainst(
    { lowStockEnabled: false, expiryEnabled: false },
    { emailEnabled: true, lowStockEnabled: true, expiryEnabled: true },
  ), false);
  assert.equal(reminderPreferencesUpdateIsValidAgainst(
    { emailEnabled: false },
    { emailEnabled: true, lowStockEnabled: false, expiryEnabled: false },
  ), true);
});
