import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';

function create() {
  const script = readFileSync(new URL('../../design/ui-redesign/prototypes/write-list.js', import.meta.url), 'utf8');
  return runInNewContext(script + '\ncreateLetterList()');
}

test('J33 · recent is per key, newest first, hides older mail without canceling it', () => {
  const box = create();
  box.put({ id: 'other', started: 123, step: 0 });
  const peer = create();
  peer.put({ id: 'other', started: 456, step: 0 });
  for (let n = 0; n < 102; n++) box.put({ id: String(n), started: 800, step: 0 });
  const recent = box.recent();
  assert.equal(recent.length, 100);
  assert.equal(recent[0].id, '101');
  assert.equal(recent.at(-1).id, '2');
  assert.equal(peer.recent().length, 1);
  assert.equal(peer.get('101'), undefined);
  assert.equal(peer.get('other').started, 456);
  box.sync(18000);
  assert.equal(box.get('other').step, 2);
  assert.equal(box.get('0').step, 2);
  assert.equal(peer.get('other').step, 0);
});

test('J33 · parallel mail advances without selection, unread and deduplication are per receipt', () => {
  const box = create();
  box.put({id:'a', started:0, step:0});
  box.put({id:'b', started:7000, step:0});
  box.sync(15000);
  assert.equal(box.get('a').step, 2);
  assert.equal(box.get('a').unread, true);
  assert.equal(box.get('b').step, 1);
  assert.equal(box.recent()[0].id, 'b');
  box.get('a').unread = false;
  box.sync(24000);
  box.put({id:'a',started:25000,step:0});
  assert.equal(box.get('a').unread, false);
  assert.equal(box.get('a').step, 2);
  assert.equal(box.get('b').unread, true);
  assert.equal(box.recent().length, 2);
  assert.equal(box.recent()[0].id, 'b');
});
