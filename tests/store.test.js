const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../store.js');

function mem() {
  var d = {};
  return {
    data: d,
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : null; },
    setItem: function (k, v) { d[k] = String(v); },
    removeItem: function (k) { delete d[k]; }
  };
}

test('userKey namespaces by uid', () => {
  assert.equal(Store.userKey('abc', 'cards'), 'sm.u.abc.cards');
  assert.notEqual(Store.userKey('abc', 'cards'), Store.userKey('xyz', 'cards'));
});

test('adoptLegacy copies un-keyed data to the first user only', () => {
  const s = mem();
  s.setItem('sm.cards', JSON.stringify([{ id: 'lib-a', reviewCount: 7 }]));
  s.setItem('sm.log', JSON.stringify([{ id: 'e1' }]));
  s.setItem('sm.settings', JSON.stringify({ sound: false }));
  s.setItem('sm.endless.resume', JSON.stringify('lib-a'));
  s.setItem('sm.cloud.meta', JSON.stringify({ init: true, cards: { 'lib-a': { t: 1 } } }));
  const r = Store.adoptLegacy('user-1', s);
  assert.equal(r.adopted, true);
  assert.equal(r.owner, 'user-1');
  assert.ok(r.copied.includes('cards') && r.copied.includes('cloud.meta'));
  assert.deepEqual(JSON.parse(s.getItem('sm.u.user-1.cards')), [{ id: 'lib-a', reviewCount: 7 }]);
  assert.deepEqual(JSON.parse(s.getItem('sm.u.user-1.log')), [{ id: 'e1' }]);
  assert.equal(JSON.parse(s.getItem('sm.u.user-1.settings')).sound, false);
  assert.equal(JSON.parse(s.getItem('sm.u.user-1.endless.resume')), 'lib-a');
  assert.equal(JSON.parse(s.getItem('sm.u.user-1.cloud.meta')).init, true);
  // originals are kept (not deleted)
  assert.ok(s.getItem('sm.cards'));
  // a second user does not take the legacy data
  const r2 = Store.adoptLegacy('user-2', s);
  assert.equal(r2.adopted, false);
  assert.equal(r2.owner, 'user-1');
  assert.equal(s.getItem('sm.u.user-2.cards'), null);
  // a repeat for the first user is also a no-op
  const r3 = Store.adoptLegacy('user-1', s);
  assert.equal(r3.adopted, false);
});

test('adoptLegacy with no un-keyed data still claims the first user, so a later one is isolated', () => {
  const s = mem();
  const r = Store.adoptLegacy('user-1', s);
  assert.equal(r.adopted, true);
  assert.deepEqual(r.copied, []);
  assert.equal(s.getItem(Store.LEGACY_FLAG), 'user-1');
  const r2 = Store.adoptLegacy('user-2', s);
  assert.equal(r2.adopted, false);
  assert.equal(s.getItem('sm.u.user-2.cards'), null);
});

test('Store.setUser isolates cards, logs, settings and the endless bookmark; sign-out hides without deleting', () => {
  Store.setUser('aaa');
  Store.saveCards([{ id: 'lib-a', reviewCount: 3 }], false);
  Store.saveLog([{ id: 'l1' }], false);
  Store.saveSettings({ sound: false, engine: 'whisper' });
  Store.saveEndlessResume('lib-a', false);
  Store.setUser('bbb');
  assert.equal(Store.loadCards(false), null);
  assert.deepEqual(Store.loadLog(false), []);
  assert.equal(Store.loadSettings().sound, true); // defaults, not aaa's
  assert.equal(Store.loadEndlessResume(false), null);
  Store.saveCards([{ id: 'lib-b', reviewCount: 0 }], false);
  Store.setUser('aaa');
  assert.equal(Store.loadCards(false)[0].reviewCount, 3);
  assert.equal(Store.loadLog(false)[0].id, 'l1');
  assert.equal(Store.loadSettings().engine, 'whisper');
  assert.equal(Store.loadEndlessResume(false), 'lib-a');
  Store.setUser(null);
  assert.equal(Store.loadCards(false), null);
  Store.setUser('aaa');
  assert.equal(Store.loadCards(false)[0].reviewCount, 3);
  // clearAll only wipes the current user
  Store.setUser('bbb');
  Store.clearAll();
  assert.equal(Store.loadCards(false), null);
  Store.setUser('aaa');
  assert.equal(Store.loadCards(false)[0].reviewCount, 3);
});

test('saveCards without a user does not write to the un-keyed sm.cards slot', () => {
  Store.setUser(null);
  assert.equal(Store.saveCards([{ id: 'x' }], false), false);
});
