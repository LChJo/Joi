/* exported createFeishuBridge */
'use strict';

// Each bridge belongs to one writing key. Grants survive changes to the recipient.
function createFeishuBridge() {
  const grants = new Map();
  const owners = new WeakMap();
  const owns = item => owners.has(item) && owners.get(item) === routes.get(item.source.bot);
  const routes = new Map();
  const receipts = new Map();
  function receive(event, deliver) {
    const {bot, tenant, chat, sender, message, mentions, body} = event;
    const binding = routes.get(bot);
    const identity = grants.get(bot);
    if (!identity || identity !== event.identity || event.connection !== binding?.connection) return null;
    if (!binding || !tenant || !message || sender !== 'user' || !body?.trim()) return null;
    if (chat !== 'p2p' && !(chat === 'group' && mentions?.includes(bot))) return null;
    const key = JSON.stringify([tenant, bot, message]);
    const existing = receipts.get(key);
    if (existing) return owns(existing) ? existing : null;
    const item = deliver({target:binding.target, body:body.trim(), source:{identity, bot, chat}});
    owners.set(item,binding);
    receipts.set(key, item);
    return item;
  }
  return {
    authorize(bot, user) {
      if (!bot || !user || (grants.has(bot) && grants.get(bot) !== user)) return false;
      grants.set(bot, user);
      return true;
    },
    owner:bot => grants.get(bot),
    grants:() => [...grants.keys()],
    revoke(bot) {
      routes.delete(bot);
      grants.delete(bot);
    },
    connection:bot => routes.get(bot)?.connection,
    owns,
    bind(bot, target, replace) {
      if (!grants.has(bot) || !target) return false;
      const occupied = [...routes].find(([name,binding]) => name !== bot && binding.target === target);
      if (occupied?.[0] !== replace) return false;
      if (occupied) routes.delete(replace);
      if (routes.has(bot)) routes.get(bot).target = target;
      else routes.set(bot,{target,connection:Symbol()});
      return true;
    },
    unbind:bot => routes.delete(bot),
    bindings:() => [...routes].map(([bot,{target}]) => [bot,target]),
    receive
  };
}
