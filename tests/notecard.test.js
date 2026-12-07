/* sm-v26-notecard: no verdict on a breath mid-verse (silence threshold + migration). */
const test = require('node:test'), assert = require('node:assert/strict');
const Store = require('../store.js');

test('notecard: a recitation ends after ~4 s of silence by default (not 1.5 s)', () => {
  assert.equal(Store.DEFAULTS.silenceMs, 4000);
});
test('notecard migration: the untouched old 1.5 s default moves to 4 s; a value the user chose is kept; runs once', () => {
  assert.equal(Store.migrateSettings({ settingsVer: 25, silenceMs: 1500 }).settings.silenceMs, 4000);
  assert.equal(Store.migrateSettings({ settingsVer: 25 }).settings.silenceMs, 4000);
  assert.equal(Store.migrateSettings({ settingsVer: 25, silenceMs: 2200 }).settings.silenceMs, 2200);
  const once = Store.migrateSettings({ settingsVer: 25, silenceMs: 1500 }).settings;
  assert.ok(once.settingsVer >= 26);
  const chosenLater = Object.assign({}, once, { silenceMs: 1500 });
  assert.equal(Store.migrateSettings(chosenLater).settings.silenceMs, 1500, 'after the migration a 1.5 s choice in Advanced is respected');
  assert.equal(Store.migrateSettings(chosenLater).changed, false);
});

test('notecard: a pass waits for Next by default (autoAdvanceMs is 0)', () => {
  assert.equal(Store.DEFAULTS.autoAdvanceMs, 0);
});
test('notecard migration: the unused old 1800 ms auto-advance default becomes wait-for-Next; a value the user chose is kept', () => {
  assert.equal(Store.migrateSettings({ settingsVer: 26, autoAdvanceMs: 1800 }).settings.autoAdvanceMs, 0);
  assert.equal(Store.migrateSettings({ settingsVer: 26 }).settings.autoAdvanceMs, 0);
  assert.equal(Store.migrateSettings({ settingsVer: 26, autoAdvanceMs: 2500 }).settings.autoAdvanceMs, 2500);
  const once = Store.migrateSettings({ settingsVer: 26, autoAdvanceMs: 1800 }).settings;
  assert.equal(once.settingsVer, 27);
  const chosenLater = Object.assign({}, once, { autoAdvanceMs: 1800 });
  assert.equal(Store.migrateSettings(chosenLater).settings.autoAdvanceMs, 1800, 'after the migration an 1800 ms choice in Advanced is respected');
  assert.equal(Store.migrateSettings(chosenLater).changed, false);
});

test('notecard: there is no miss auto-advance setting; a miss always waits for a tap', () => {
  assert.equal(Store.DEFAULTS.autoAdvanceMissMs, undefined);
  assert.ok(!('autoAdvanceMissMs' in Store.DEFAULTS));
});
