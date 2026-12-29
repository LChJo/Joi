import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openRuntimeDatabaseFixture } from '../support/runtime-database-fixture.js';
import { SqliteResultExports } from '../../src/main/infrastructure/persistence/sqlite-result-exports.js';
import { SqliteMailbox } from '../../src/main/infrastructure/persistence/sqlite-mailbox.js';

it('J29 AC-57 resolves an archived mail by mailbox and message without exporting a draft or changing read state', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'joi-mail-export-'));
  const database = await openRuntimeDatabaseFixture(path.join(root, 'test.sqlite'));
  try {
    const jobs = new SqliteResultExports(database);
    const mailbox = new SqliteMailbox(database);
    const mailId = 'mail:one';
    const body = '## 邮件\n\n**正文**\n';
    database.transaction(db => {
      db.prepare("INSERT INTO desktop_mail_letters(id,sender,recipient,kind,subject,body,created_at,recipient_archived) VALUES (?,'writer:sender','joi','response','主题',?,'now',1)").run(mailId, body);
      db.prepare("INSERT INTO desktop_mail_drafts(id,sender,recipient,subject,body,updated_at) VALUES ('d','joi','r','draft','draft body','now')").run();
      db.prepare("INSERT INTO desktop_mail_letters(id,sender,recipient,kind,subject,body,created_at) VALUES ('other','a','b','note','other','other body','now')").run();
    });
    const snapshot = jobs.readMail('joi', mailId);
    expect(snapshot).toEqual({ title: '主题', body: mailbox.read('joi').letters[0]?.body });
    expect(jobs.readMail('joi', 'd')).toBeNull();
    expect(jobs.readMail('joi', 'other')).toBeNull();
    expect(jobs.readMail('joi', 'missing')).toBeNull();
    expect(() => jobs.readMail('writer:sender', mailId)).toThrow();
    const common = { format: 'md' as const, digest: 'sha', idempotencyKey: 'mail-export', body, title: '主题' };
    const input = { ...common, mailId, mailOwner: 'joi' };
    const job = await jobs.create(input);
    expect(await jobs.find(input)).toEqual(job);
    expect(jobs.record(job.exportId)).toMatchObject({ mailId, mailOwner: 'joi', body });
    for (const source of [{ goalId: mailId }, { replyRequestId: mailId }, { mailId, mailOwner: 'other' }]) {
      await expect(jobs.find({ ...common, ...source })).rejects.toThrow('export_idempotency_conflict');
    }
    expect(mailbox.read('joi').letters[0]).toMatchObject({ phase: 'done', archived: true });
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

it('AC-57 reads only direct home replies and keeps reply and result identities distinct across reopen', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'joi-reply-export-'));
  const databasePath = path.join(root, 'test.sqlite');
  let database = await openRuntimeDatabaseFixture(databasePath);
  try {
    const body = '## Answer\n\n正文  \n';
    database.transaction(db => {
      const insert = db.prepare("INSERT INTO desktop_chat_messages(request_id,request_hash,message_json,origin,created_at) VALUES (?,'hash',?,'CHAT','now')");
      for (const message of [
        { requestId: 'home', kind: 'reply' }, { requestId: 'other', kind: 'reply' },
        { requestId: 'group', kind: 'reply', fromGroup: 'w' }, { requestId: 'ask', kind: 'ask' },
        { requestId: 'receipt', kind: 'dispatched' },
      ]) insert.run(message.requestId, JSON.stringify({ ...message, input: 'Question', reply: body }));
    });
    let jobs = new SqliteResultExports(database);
    expect(jobs.readReply('home')).toBe(body);
    for (const key of ['group', 'ask', 'receipt', 'missing']) expect(jobs.readReply(key)).toBeNull();
    const common = { format: 'md' as const, title: 'Joi', body, digest: 'sha', idempotencyKey: 'same' };
    const input = { ...common, replyRequestId: 'home' };
    const first = await jobs.create(input);
    expect(first.exportId).toBeTruthy();
    expect(first).toEqual({ exportId: first.exportId, status: 'queued', filenames: [], count: 0 });
    database.close();
    database = await openRuntimeDatabaseFixture(databasePath);
    jobs = new SqliteResultExports(database);
    expect(await jobs.find(input)).toEqual(first);
    expect(await jobs.create(input)).toEqual(first);
    expect(jobs.record(first.exportId)).toMatchObject({ replyRequestId: 'home', format: 'md', body });
    for (const source of [{ goalId: 'home' }, { replyRequestId: 'other' }]) {
      await expect(jobs.find({ ...common, ...source })).rejects.toThrow('export_idempotency_conflict');
      await expect(jobs.create({ ...common, ...source })).rejects.toThrow('export_idempotency_conflict');
    }
    expect(database.transaction(c => c.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'result.export'").get())?.n).toBe(1);
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

it('persists a private snapshot and exactly one outbox job across reopen and rejects key reuse', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'joi-export-test-'));
  const databasePath = path.join(root, 'test.sqlite');
  let database = await openRuntimeDatabaseFixture(databasePath);
  try {
    let jobs = new SqliteResultExports(database);
    const input = { goalId: 'goal', format: 'pdf' as const, body: '# Only final', title: 'title', digest: 'digest', idempotencyKey: 'stable' };
    const first = await jobs.create(input);
    expect(await jobs.create(input)).toEqual(first);
    expect(JSON.stringify(first)).not.toContain('Only final');
    expect(database.transaction(c => c.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'result.export'").get())?.n).toBe(1);
    database.close(); database = await openRuntimeDatabaseFixture(databasePath); jobs = new SqliteResultExports(database);
    expect(await jobs.create(input)).toEqual(first);
    expect(jobs.record(first.exportId)?.body).toBe(input.body);
    await expect(jobs.create({ ...input, digest: 'changed' })).rejects.toThrow('export_idempotency_conflict');
    jobs.update(first.exportId, 'completed', ['result.pdf']);
    expect(await jobs.get(first.exportId)).toEqual({ exportId: first.exportId, status: 'completed', filenames: ['result.pdf'], count: 1 });
    expect(await jobs.get('missing')).toBeNull();
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

it('persists selected result identity across reopen and rejects idempotency reuse for another result with the same body', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'joi-history-export-test-'));
  const databasePath = path.join(root, 'test.sqlite');
  let database = await openRuntimeDatabaseFixture(databasePath);
  try {
    let jobs = new SqliteResultExports(database);
    const common = { goalId: 'goal', format: 'png' as const, body: '# Identical delivery', title: 'Synthetic', digest: 'same-digest', idempotencyKey: 'history-stable' };
    const input = { ...common, resultId: '1'.repeat(32) };
    database.transaction(db => {
      const now = '2026-11-02T00:00:00.000Z';
      db.prepare(`INSERT INTO joi_inbox_messages
        (input_id,idempotency_key,body,status,created_at,updated_at) VALUES ('goal','goal','Synthetic','CONSUMED',?,?)`).run(now, now);
      for (const resultId of [input.resultId, '2'.repeat(32)]) db.prepare(`INSERT INTO joi_goal_result_history
        (result_id,goal_input_id,source_key,completed_at,status,body) VALUES (?,'goal',?,?,'COMPLETED',?)`)
        .run(resultId, `turn:${resultId}`, now, input.body);
    });
    const first = await jobs.create(input);
    expect(await jobs.find(input)).toEqual(first);
    database.close(); database = await openRuntimeDatabaseFixture(databasePath); jobs = new SqliteResultExports(database);
    expect(await jobs.create(input)).toEqual(first);
    expect(jobs.record(first.exportId)?.body).toBe(input.body);
    for (const target of [{ ...common, resultId: '2'.repeat(32) }, common]) {
      await expect(jobs.find(target)).rejects.toThrow('export_idempotency_conflict');
      await expect(jobs.create(target)).rejects.toThrow('export_idempotency_conflict');
    }
    expect(database.transaction(c => c.prepare("SELECT count(*) AS n FROM outbox WHERE kind = 'result.export'").get())?.n).toBe(1);
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});
