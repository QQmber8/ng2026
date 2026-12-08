import { test } from 'node:test';
import assert from 'node:assert/strict';
import { save, load, importFile } from '../js/core/store.js';
import { initialState, reduce } from '../js/core/state.js';

function fakeStorage({ failWrites = false } = {}) {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      if (failWrites) throw new Error('QuotaExceededError');
      m.set(k, String(v));
    },
    removeItem: (k) => m.delete(k),
    _m: m,
  };
}

test('save/load round-trip, last room, corrupted data -> null', () => {
  const prev = globalThis.localStorage;
  try {
    globalThis.localStorage = fakeStorage();
    assert.equal(load(), null);
    let s = initialState({ room: 'ABCDEF', hostKey: 'k' });
    s = reduce(s, { type: 'screen/go', screen: 'lobby' }, { now: 1 });
    assert.equal(save(s), true);
    assert.deepEqual(load(), s);
    assert.deepEqual(load('ABCDEF'), s);
    assert.equal(load('ZZZZZZ'), null);
    globalThis.localStorage.setItem('ng26.state.ABCDEF', '{broken');
    assert.equal(load('ABCDEF'), null);
    assert.equal(save({ nope: 1 }), false);
    globalThis.localStorage = fakeStorage({ failWrites: true });
    const orig = console.error;
    console.error = () => {};
    try {
      assert.equal(save(s), false, 'quota error does not throw');
    } finally {
      console.error = orig;
    }
  } finally {
    globalThis.localStorage = prev;
  }
});

test('importFile accepts a saved state and rejects junk', async () => {
  const s = initialState({ room: 'ABCDEF', hostKey: 'k' });
  const ok = await importFile(new Blob([JSON.stringify(s)]));
  assert.deepEqual(ok, s);
  await assert.rejects(importFile(new Blob(['not json'])));
  await assert.rejects(importFile(new Blob(['{"v":2}'])));
});
