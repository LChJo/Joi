/* exported createFeishuBridge */
'use strict';

// Bindings and receipts belong to a single writing key.
function createFeishuBridge() {
  let identity;
  const owners = new WeakMap();
  const owns = item => owners.has(item) && owners.get(item) === routes.get(item.source.bot);
  const routes = new Map();
  const receipts = new Map();
  function receive(event, deliver) {
    const {bot, tenant, chat, sender, message, mentions, body} = event;
    const binding = routes.get(bot);
    if (!identity || identity !== event.identity || event.connection !== binding?.connection) return null;
    if (!binding || !tenant || !message || sender !== 'user' || !body?.trim()) return null;
    if (chat !== 'p2p' && !(chat === 'group' && mentions?.includes(bot))) return null;
    const key = JSON.stringify([identity, tenant, bot, message]);
    const existing = receipts.get(key);
    if (existing) return owns(existing) ? existing : null;
    const item = deliver({target:binding.target, body:body.trim(), source:{identity, bot, chat}});
    owners.set(item,binding);
    receipts.set(key, item);
    return item;
  }
  return {
    connect(id) {
      if (id === identity) return;
      routes.clear();
      identity = id;
    },
    get identity() { return identity; },
    connection:bot => routes.get(bot)?.connection,
    owns,
    bind(bot, target) {
      if (!identity) return;
      if (routes.has(bot)) routes.get(bot).target = target;
      else routes.set(bot,{target,connection:Symbol()});
    },
    unbind:bot => routes.delete(bot),
    bindings:() => [...routes].map(([bot,{target}]) => [bot,target]),
    receive
  };
}
