import type { DatabaseSync } from "node:sqlite";
import type { ConversationTurn } from "../../application/ports/mailbox.js";
import { feishuBackground } from "../../application/remote/feishu-conversation.js";
import { publicLetterText } from "../../application/remote/public-letter.js";
import { sanitizeAgentConversationText as safe } from "../../application/partners/agent-conversation-presentation.js";

// Resolve references inside the original grant. A later rebind cannot redirect older correspondence.
const candidates = `
  SELECT d.rowid AS sequence, d.message_ms, m.body, r.body AS reply,
    CASE WHEN c.parent_id IN (d.origin, d.card_id, d.forward_id) THEN 'parent'
         WHEN c.root_id IN (d.origin, d.card_id, d.forward_id) THEN 'root' END AS relation
  FROM feishu_deliveries c
  JOIN remote_letters current ON current.id=c.letter_id
  JOIN desktop_mail_letters request ON request.id=current.id
  JOIN feishu_deliveries d ON d.binding=c.binding AND d.app=c.app AND d.tenant=c.tenant
    AND d.chat=c.chat AND d.author=c.author
  JOIN remote_letters prior ON prior.id=d.letter_id AND prior.key_id=current.key_id
  JOIN desktop_mail_letters m ON m.id=prior.id AND m.sender=request.sender AND m.recipient=request.recipient
  LEFT JOIN desktop_mail_jobs j ON j.id=m.job_id
  LEFT JOIN desktop_mail_letters r ON r.id=coalesce(m.direct_reply_id,j.reply_id)
    AND r.sender=m.recipient AND r.recipient=m.sender
  WHERE c.letter_id=? AND m.failure IS NULL
    AND (d.message_ms,d.rowid)<(c.message_ms,c.rowid)`;

export function feishuConversation(db: DatabaseSync, id: string): { conversation?: ConversationTurn[] } {
  const source = db.prepare(`SELECT app,tenant,binding,parent_id,root_id,in_thread,thread_id
    FROM feishu_deliveries WHERE letter_id=?`).get(id);
  if (!source) return {};
  const references = new Set([source.parent_id, source.root_id].filter((v): v is string => typeof v === "string" && v !== ""));
  const history = new Map<number, { time: number; sequence: number; turn: ConversationTurn }>();
  const collect = (filter: string, ...sequenceIds: number[]) => {
    for (const row of db.prepare(candidates + filter).all(id, ...sequenceIds)) {
      const sequence = Number(row.sequence);
      history.set(sequence, {
        sequence,
        time: Number(row.message_ms),
        turn: {
          input: safe(String(row.body)),
          ...(row.reply ? { reply: publicLetterText(String(row.reply)) } : { pending: true }),
          ...(row.relation === "parent" || row.relation === "root" ? { relation: row.relation } : {}),
        },
      });
    }
  };
  // A quote without a verifiable source must not pick up unrelated recent messages.
  if (source.thread_id || (!source.in_thread && !references.size)) {
    collect(`
      AND d.thread_id IS c.thread_id AND d.in_thread=c.in_thread
      ORDER BY d.message_ms DESC,d.rowid DESC LIMIT 6`);
  }
  if (references.size) {
    // Only a unique source or card can establish a quoted turn.
    const lookup = db.prepare(`
      SELECT rowid AS sequence FROM feishu_deliveries WHERE app=? AND tenant=? AND (origin=? OR forward_id=?)
      UNION SELECT rowid AS sequence FROM feishu_deliveries WHERE binding=? AND card_id=? LIMIT 2`);
    for (const ref of references) {
      const matches = lookup.all(String(source.app), String(source.tenant), ref, ref, String(source.binding), ref);
      if (matches.length === 1) {
        collect(" AND d.rowid=? AND (d.in_thread=0 OR d.thread_id=c.thread_id)", Number(matches[0]?.sequence));
      }
    }
  }
  return feishuBackground([...history.values()]
    .sort((a, b) => a.time - b.time || a.sequence - b.sequence)
    .map(({ turn }) => turn));
}
