import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';

function setup() {
  const scripts = ['write-list', 'feishu'].map(name =>
    readFileSync(new URL('../../design/ui-redesign/prototypes/'+name+'.js', import.meta.url), 'utf8'));
  const { inbox, bots } = runInNewContext(scripts.join('\n')+'\n({ inbox:createLetterList(), bots:createFeishuBridge() })');
  bots.connect('profile-a');
  const accept = event => bots.receive({connection:bots.connection(event.bot),...event}, letter => inbox.put({
    ...letter, id:String(inbox.recent().length), step:0, started:0
  }));
  return { inbox, bots, accept };
}

const dm = {identity:'profile-a', bot:'a', tenant:'tenant', chat:'p2p', sender:'user', message:'1', body:'检查订阅页'};
test('J37 · multiple destinations per key, rebind only affects new letters, detach stops intake', () => {
  const {accept, bots} = setup();
  bots.bind('a','joi');
  bots.bind('b','weekly');
  const first = accept(dm);
  assert.equal(first.target,'joi');
  assert.equal(accept({...dm,bot:'b'}).target,'weekly');
  assert.equal(setup().accept(dm),null);
  bots.bind('a','research');
  assert.equal(accept(dm),first);
  assert.equal(accept({...dm,message:'2'}).target,'research');
  bots.unbind('a');
  assert.equal(accept({...dm,message:'3'}),null);
  assert.equal(first.target,'joi');
});
test('J38 · only direct user messages or actual group mentions, ignore echoes and duplicates', () => {
  const {accept, bots, inbox} = setup();
  bots.bind('a','weekly');
  const group = {...dm,chat:'group',body:'@a 读者反馈',mentions:['b']};
  for (const invalid of [group,{...dm,body:'  '},{...dm,sender:'bot'},{...dm,chat:'unknown'}])
    assert.equal(accept(invalid), null);
  const hit = {...group, mentions:['a','b']};
  assert.equal(accept(hit),accept({...hit,event:'retry'}));
  assert.equal(inbox.recent().length,1);
  assert.equal(inbox.recent()[0].source.chat,'group');
});
test('J39 · card follows the same receipt through processing and reply without creating new mail', () => {
  const {accept,bots,inbox} = setup();
  bots.bind('a','joi');
  const letter = accept(dm);
  inbox.sync(6100);
  assert.equal(letter.step,1);
  inbox.sync(15100);
  assert.equal(accept(dm),inbox.get(letter.id));
  assert.equal(letter.step,2);
  assert.equal(inbox.recent().length,1);
});

test('J40 · key-specific identities scope intake, cards and stale callbacks', () => {
  const a = setup(), b = setup();
  b.bots.connect('profile-b');
  b.bots.bind('a','trip');
  assert.equal(b.accept(dm),null);
  const other = {...dm, identity:'profile-b'};
  assert.equal(a.accept(other),null);
  assert.equal(b.accept(other).target,'trip');
  a.bots.bind('a','joi');
  const old = a.accept(dm);
  assert.ok(a.bots.owns(old));
  assert.ok(!b.bots.owns(old));
  a.bots.connect('new-profile');
  assert.equal(a.bots.bindings().length,0);
  a.bots.bind('a','research');
  assert.equal(a.accept({...dm,message:'stale'}),null);
  assert.ok(!a.bots.owns(old));
  assert.equal(a.accept({...dm,identity:'new-profile'}).target,'research');
  assert.equal(b.accept(other).target,'trip');
});

test('J40 · reconnecting an identically named profile and bot cannot take over earlier cards', () => {
  const {bots,accept} = setup();
  bots.bind('a','joi');
  const old = accept(dm);
  const stale = {...dm, connection:bots.connection('a'), message:'late'};
  bots.connect(null);
  bots.connect('profile-a');
  bots.bind('a','joi');
  assert.equal(accept(stale),null);
  assert.equal(bots.owns(old),false);
  assert.equal(accept(dm),null);
  const active = accept({...dm,message:'new'});
  const detached = {...dm,connection:bots.connection('a'), message:'detached'};
  bots.unbind('a');
  bots.bind('a','weekly');
  assert.equal(accept(detached),null);
  assert.equal(bots.owns(active),false);
});
