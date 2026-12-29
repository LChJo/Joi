import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { SqliteDesktopChat } from "../../src/main/infrastructure/persistence/sqlite-desktop-chat.js";
import { AgentService } from "../../src/main/application/agents/agent-service.js";
import { LifeService } from "../../src/main/application/lives/life-service.js";
import { WorkbenchRegistryService } from "../../src/main/application/joi/workbench-registry-service.js";
import { PartnerRegistryService } from "../../src/main/application/partners/partner-registry-service.js";
import { LegacyLifeStoreAdapter } from "../../src/main/infrastructure/persistence/legacy-life-store-adapter.js";
import { SqliteJoiInboxRepository } from "../../src/main/infrastructure/persistence/sqlite-joi-inbox-repository.js";
import { SqlitePartnerRegistryRepository } from "../../src/main/infrastructure/persistence/sqlite-partner-registry-repository.js";
import { SqliteWorkbenchAgentScan } from "../../src/main/infrastructure/persistence/sqlite-workbench-agent-scan.js";
import { SqliteHistoricalMemoryStore } from "../../src/main/infrastructure/persistence/sqlite-historical-memory-store.js";
import { latestMigrationVersion, openRuntimeDatabase } from "../../src/main/infrastructure/persistence/runtime-database.js";
import { TestClock, TestIds } from "../support/runtime-fixture.js";
import { SqliteGoalLivenessStore } from "../../src/main/infrastructure/persistence/sqlite-goal-liveness-store.js";
import { GoalLivenessComponent } from "../../src/main/application/actors/components/goal-liveness-component.js";

let latestSchemaVersion: number | undefined;
async function expectedSchemaVersion(): Promise<number> {
  latestSchemaVersion ??= await latestMigrationVersion(path.resolve("resources/migrations"));
  return latestSchemaVersion;
}

async function copyMigrationsThrough(destination: string, maximumVersion: number): Promise<void> {
  await mkdir(destination, { recursive: true });
  const source = path.resolve("resources/migrations");
  for (const filename of await readdir(source)) {
    const version = Number.parseInt(filename.split("_", 1)[0] ?? "", 10);
    if (Number.isSafeInteger(version) && version <= maximumVersion) await copyFile(path.join(source, filename), path.join(destination, filename));
  }
}

// Schema upgrade cases run real migrations, including their durable commits.
vi.setConfig({ testTimeout: process.env.CI ? 60_000 : 5_000 });

describe("JOI-01 non-destructive migration", () => {
  it("AC-57 preserves pending goal exports when adding direct reply sources", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-export-upgrade-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const old = path.join(root, "previous");
    try {
      await copyMigrationsThrough(old, 159);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: old });
      try {
        previous.transaction(db => db.exec("INSERT INTO result_exports (export_id,idempotency_key,goal_id,format,digest,body,basename,status,created_at) VALUES ('e','key','goal','pdf','sha','body','name','queued','now')"));
      } finally { previous.close(); }
      const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        expect(upgraded.transaction(db => db.prepare("SELECT source_kind,source_id,body,status FROM result_exports WHERE export_id='e'").get()))
          .toEqual({ source_kind: 'goal', source_id: 'goal', body: 'body', status: 'queued' });
      } finally { upgraded.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("J05 keeps pending chat replies through upgrade and consumption without fabricating lost text", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-chat-replies-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const old = path.join(root, "previous");
    try {
      await copyMigrationsThrough(old, 158);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: old });
      try {
        previous.transaction(db => db.exec(`
          INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at)
            VALUES ('g','g','original','CONSUMED','now','now');
          INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,source_key) VALUES
            ('g',2,'USER','gone',4,NULL),('g',3,'USER','next',4,NULL),('g',4,'USER','choice',6,'question:q');
          INSERT INTO desktop_continuations(goal_id,source_revision,created_at) VALUES ('g',2,'first'),('g',3,'second');
          UPDATE joi_goal_requirement_sources SET handled_once=1 WHERE source_revision=2;`));
      } finally { previous.close(); }
      const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        upgraded.transaction(db => db.exec("UPDATE joi_goal_requirement_sources SET handled_once=1 WHERE source_revision IN (3,4)"));
      } finally { upgraded.close(); }
      const reopened = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        expect(new SqliteDesktopChat(reopened).task("g").continuations).toMatchObject([{ id: "2", text: "" }, { id: "3", text: "next" }]);
        expect(reopened.transaction(db => db.prepare("SELECT source_revision FROM desktop_reply_transcripts").all())).toEqual([{ source_revision: 3 }]);
        expect(reopened.transaction(db => db.prepare("SELECT sum(body_chars) AS n FROM joi_goal_requirement_sources").get()?.n)).toBe(0);
      } finally { reopened.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("J37 upgrades pending requests without disturbing an already linked bot", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-feishu-upgrade-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const old = path.join(root, "previous");
    try {
      await copyMigrationsThrough(old, 150);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: old });
      try {
        previous.transaction(db => db.exec(`
          INSERT INTO letter_keys(id,name,verifier,tail,created_at) VALUES('a','one','mock','mock','2026-01-01');
          INSERT INTO feishu_accounts(key_id,label,requested) VALUES('a','Team',1);
          INSERT INTO feishu_bots(id,key_id,app,profile,open_id,name,recipient,binding)
            VALUES('b','a','cli_test','legacy','ou_test','News','joi','bound');`));
      } finally { previous.close(); }
      const db = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        expect(db.transaction(c => c.prepare("SELECT principal,requested,binding FROM feishu_accounts JOIN feishu_bots USING(key_id)").get()))
          .toMatchObject({principal:null,requested:0,binding:"bound"});
      } finally { db.close(); }
    } finally { await rm(root, { force: true, recursive: true }); }
  });

  it("J37 preserves per-bot authorizations and routes when upgrading a 154 writer database", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-feishu-bots-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const old = path.join(root, "previous");
    try {
      await copyMigrationsThrough(old, 154);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: old });
      try {
        previous.transaction((db) =>
          db.exec(`
          INSERT INTO letter_keys(id,name,verifier,tail,created_at) VALUES('a','one','mock','mock','2026-01-01');
          INSERT INTO feishu_accounts(key_id,label,principal) VALUES('a','Team','user-a');
          INSERT INTO feishu_bots(id,key_id,app,profile,open_id,name,recipient,binding)
            VALUES('one','a','cli_one','p1','ou_one','News','joi','bound'),
                  ('two','a','cli_two','p2','ou_two','Report',NULL,NULL),
                  ('three','a','cli_three','p3','ou_three','Archive','joi','older');
          UPDATE feishu_bots SET bound_at='2026-12-24' WHERE id='one';
          UPDATE feishu_bots SET bound_at='2026-12-19' WHERE id='three';`),
        );
      } finally {
        previous.close();
      }
      const db = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        expect(
          db.transaction((c) =>
            c.prepare("SELECT authorized_by,authorized_principal,recipient,binding FROM feishu_bots ORDER BY id").all(),
          ),
        ).toEqual([
          { authorized_by: "Team", authorized_principal: "user-a", recipient: "joi", binding: "bound" },
          { authorized_by: "Team", authorized_principal: "user-a", recipient: null, binding: null },
          { authorized_by: "Team", authorized_principal: "user-a", recipient: null, binding: null },
        ]);
        expect(() =>
          db.transaction((c) =>
            c.prepare("UPDATE feishu_bots SET recipient='joi', binding='duplicate' WHERE id='two'").run(),
          ),
        ).toThrow(/UNIQUE/);
      } finally {
        db.close();
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  it("J03 J07 projects 0.1.23 workbenches as distinct groups without copying history or reviving archives", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-group-upgrade-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const old = path.join(root, "previous");
    try {
      await copyMigrationsThrough(old, 141);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: old });
      try {
        expect(previous.inspect().schemaVersion).toBe(141);
        previous.transaction(db => {
          for (const id of ["first", "second", "filed"]) {
            db.prepare("INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at) VALUES (?, '周刊', ?, '', '编辑部', '', ?, ?, '2026-11-01', '2026-11-01')")
              .run(id, "profile-" + id, "scope-" + id, id === "filed" ? "ARCHIVED" : "ACTIVE");
          }
          db.exec("INSERT INTO conversations(conversation_id, workbench_id, title, updated_at) VALUES ('past','first','旧任务','2026-11-02')");
          db.exec("INSERT INTO joi_inbox_messages(input_id,idempotency_key,workbench_id,body,status,created_at,updated_at) VALUES ('goal','goal','first','test','CONSUMED','2026-11-01','2026-11-01')");
        });
      } finally { previous.close(); }
      const db = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        expect(db.inspect().schemaVersion).toBe(await expectedSchemaVersion());
        const store = new SqliteDesktopChat(db);
        const full = store.read();
        expect(full.groups).toEqual(expect.arrayContaining([
          expect.objectContaining({ workbenchId: "first", name: "周刊", taskCount: 2, archived: false }),
          expect.objectContaining({ workbenchId: "second", name: "周刊", taskCount: 0, partnerIds: [], archived: false }),
          expect.objectContaining({ workbenchId: "filed", archived: true }),
        ]));
        expect(full.goals).toContainEqual(expect.objectContaining({ goalId: "goal", workbenchId: "first" }));
        expect(db.transaction(c => c.prepare("SELECT COUNT(*) AS n FROM desktop_groups").get()?.n)).toBe(0);
        expect(store.read("groups")).toEqual({ groups: full.groups.map(group => {
          const copy = { ...group };
          delete copy.taskCount;
          return copy;
        }), messages: [], goals: [], reports: [] });
      } finally { db.close(); }
    } finally { await rm(root, { force: true, recursive: true }); }
  });

  it("adds completion receipts without declaring legacy delivery or changing settled goals", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-closure-upgrade-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const previousMigrations = path.join(root, "previous");
    try {
      await copyMigrationsThrough(previousMigrations, 137);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: previousMigrations });
      try {
        previous.transaction(db => {
          db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at)
            VALUES ('legacy-goal','legacy-goal','Synthetic legacy goal','CONSUMED','2026-12-01','2026-12-01')`).run();
          db.prepare(`INSERT INTO joi_goal_outcomes(input_id,result_revision,disposition,completion_summary,completed_at,updated_at)
            VALUES ('legacy-goal',1,'COMPLETED','Synthetic saved result','2026-12-01','2026-12-01')`).run();
        });
      } finally { previous.close(); }
      const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
        expect(upgraded.transaction(db => ({
          deliveries: db.prepare("SELECT COUNT(*) AS count FROM joi_goal_delivery_receipts").get()?.count,
          decisions: db.prepare("SELECT COUNT(*) AS count FROM joi_goal_completion_decisions").get()?.count,
          outcome: db.prepare("SELECT disposition FROM joi_goal_outcomes WHERE input_id='legacy-goal'").get()?.disposition,
          input: db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id='legacy-goal'").get()?.status,
        }))).toEqual({ deliveries: 0, decisions: 0, outcome: "COMPLETED", input: "CONSUMED" });
      } finally { upgraded.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("upgrades aggregated goal titles using original input and restores only cited AI history", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-reply-upgrade-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const migrationsDirectory = path.join(root, "previous");
    try {
      await copyMigrationsThrough(migrationsDirectory, 133);
      const previous = await openRuntimeDatabase({databasePath, migrationsDirectory});
      const original = "审阅以下字面示例\n\n[用户补充] 示例";
      const defaultReply = "[问答补充，不构成独立授权或本人签署]\n采用推荐范围";
      try {
        previous.transaction(db => {
          const inbox = db.prepare("INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,created_at,updated_at) VALUES (?,?,?,'CONSUMED','now','now')");
          inbox.run("goal","goal",original+"\n\n[用户补充] 继续\n\n[用户补充] 请保存结果\n\n"+defaultReply);
          inbox.run("legacy","legacy","旧目标\n\n[用户补充] 临时追问");
          inbox.run("literal","literal",original);
          inbox.run("literal-without-source","literal-without-source",original);
          inbox.run("missing-reply-source","missing-reply-source",original+"\n\n[用户补充] 未独立保存的回复");
          const src = db.prepare("INSERT INTO joi_goal_requirement_sources(goal_input_id,source_revision,kind,body,body_chars,read_offset) VALUES (?,?,'USER',?,?,?)");
          for (const [index, body] of [original,"继续","请保存结果",defaultReply].entries()) src.run("goal",index+1,body,body.length,body.length);
          src.run("literal",1,original,original.length,original.length);
          src.run("missing-reply-source",1,original,original.length,original.length);
          db.prepare("INSERT INTO joi_goal_requirements VALUES ('goal','wb',1,3)").run();
          db.prepare("INSERT INTO joi_goal_requirement_snapshots VALUES ('goal',0,'[]'),('goal',1,?)").run(JSON.stringify([
            {id:"save",kind:"DELIVERABLE",text:"保存每次审阅结果",scope:"GLOBAL",mandatory:true,source:{sourceRevision:3,start:0,end:5}},
          ]));
        });
      } finally {previous.close();}
      const after = await openRuntimeDatabase({databasePath,migrationsDirectory:path.resolve("resources/migrations")});
      try {
        const inbox = new SqliteJoiInboxRepository(after);
        expect(await inbox.readDisplayText("goal")).toBe(original+"\n\n补充1：保存每次审阅结果");
        expect(await inbox.readDisplayText("legacy")).toBe("旧目标\n\n[用户补充] 临时追问");
        expect(await inbox.readDisplayText("literal")).toBe(original);
        expect(await inbox.readDisplayText("literal-without-source")).toBe(original);
        expect(await inbox.readDisplayText("missing-reply-source")).toBe(original+"\n\n[用户补充] 未独立保存的回复");
        expect(after.transaction(db=>db.prepare("SELECT body FROM joi_inbox_messages WHERE input_id='legacy'").get())?.body).toContain("临时追问");
      } finally {after.close();}
    } finally {await rm(root,{recursive:true,force:true});}
  });

  it("registers unfinished branch inspections when upgrading an existing leader workbench", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-inspection-upgrade-"));
    const databasePath = path.join(root, "runtime.sqlite");
    const migrationsDirectory = path.join(root, "previous");
    const now = "2026-12-01T00:00:00.000Z";
    try {
      await copyMigrationsThrough(migrationsDirectory, 132);
      const before = await openRuntimeDatabase({ databasePath, migrationsDirectory });
      try {
        before.transaction(db => {
          db.prepare(`INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','Synthetic','p','','','','m','ACTIVE',?,?)`).run(now,now);
          db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
            VALUES ('goal','goal','Synthetic','CONSUMED','wb',?,?)`).run(now,now);
          for (const status of ["PENDING","ROUTED","CONSUMED"]) {
            const id = "joi_stability:branch:" + status;
            db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
              VALUES (?,?,'Synthetic',?,'wb','goal',?,?)`).run(id,id,status,now,now);
          }
        });
      } finally { before.close(); }
      const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory:path.resolve("resources/migrations") });
      try {
        const records = upgraded.transaction(db => db.prepare(`SELECT input_id,kind,status,epoch FROM joi_goal_intents
          WHERE input_id GLOB 'joi_stability:branch:*' ORDER BY input_id`).all());
        expect(records).toEqual([
          {input_id:"joi_stability:branch:PENDING",kind:"INSPECT",status:"PENDING",epoch:1},
          {input_id:"joi_stability:branch:ROUTED",kind:"INSPECT",status:"RUNNING",epoch:1},
        ]);
      } finally { upgraded.close(); }
    } finally { await rm(root,{recursive:true,force:true}); }
  });

  it("restores incorrectly suspended queue eligibility without resetting real execution owners or user pauses", async()=>{
    const root=await mkdtemp(path.join(os.tmpdir(),'joi-auto-pause-upgrade-'));
    const previousMigrations=path.join(root,'migrations'),databasePath=path.join(root,'runtime.sqlite');
    const now='2026-11-28T00:00:00.000Z';
    try{
      await copyMigrationsThrough(previousMigrations,124);
      const before=await openRuntimeDatabase({databasePath,migrationsDirectory:previousMigrations});
      try{before.transaction(db=>{
        db.prepare(`INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
          VALUES ('wb','Synthetic','p','','','','m','ACTIVE',?,?)`).run(now,now);
        for(const id of ['auto','manual','quiescent'])db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES (?,?,'Synthetic','CONSUMED','wb',?,?)`).run(id,id,now,now);
        db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',epoch=7,paused_reason='goal_queue_stalled',no_progress_count=3,next_check_at=NULL WHERE goal_input_id='auto'").run();
        db.prepare("UPDATE joi_goal_liveness SET user_paused=1,paused_reason='user_paused',next_check_at=NULL WHERE goal_input_id='manual'").run();
        db.prepare("UPDATE joi_goal_liveness SET next_check_at=NULL WHERE goal_input_id='quiescent'").run();
        db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at) VALUES ('old-turn','auto','wb','session','COMPLETED',?,?)`).run(now,now);
        db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at) VALUES ('queued','wb','auto','Synthetic','{}','WRITE','PLANNED',?,?)`).run(now,now);
        db.prepare(`INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation,access_mode) VALUES ('queued','synthetic','synthetic',1,'WRITE')`).run();
        db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,result_revision,created_at,updated_at)
          VALUES ('joi_result_input:goal:auto','result','Synthetic','CONSUMED','wb','auto',2,?,?)`).run(now,now);
        db.prepare(`INSERT INTO joi_goal_result_sets(original_input_id,revision,synthesized_revision,synthetic_input_id,updated_at) VALUES ('auto',2,1,'joi_result_input:goal:auto',?)`).run(now);
        db.prepare("UPDATE joi_goal_liveness SET next_check_at=NULL WHERE goal_input_id='auto'").run();
      });}finally{before.close();}
      for(let i=0;i<2;i++){
        const upgraded=await openRuntimeDatabase({databasePath,migrationsDirectory:path.resolve('resources/migrations')});
        try{upgraded.transaction(db=>{
          expect(db.prepare("SELECT paused_reason,epoch,no_progress_count,next_check_at FROM joi_goal_liveness WHERE goal_input_id='auto'").get()).toEqual({paused_reason:null,epoch:7,no_progress_count:0,next_check_at:'2026-11-28T00:03:00.000Z'});
          expect(db.prepare("SELECT user_paused,paused_reason,next_check_at FROM joi_goal_liveness WHERE goal_input_id='manual'").get()).toEqual({user_paused:1,paused_reason:'user_paused',next_check_at:null});
          expect(db.prepare("SELECT next_check_at FROM joi_goal_liveness WHERE goal_input_id='quiescent'").get()).toEqual({next_check_at:null});
          expect(db.prepare("SELECT status FROM work_items WHERE work_id='queued'").get()).toEqual({status:'PLANNED'});
          expect(db.prepare("SELECT COUNT(*) n FROM workspace_write_waiters WHERE work_id='queued'").get()).toEqual({n:1});
          expect(db.prepare("SELECT status FROM joi_inbox_messages WHERE input_id='joi_result_input:goal:auto'").get()).toEqual({status:'PENDING'});
        });}finally{upgraded.close();}
      }
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("retires recurring internal queues without deleting original inputs or unsettled owners", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-internal-roots-"));
    const previousMigrations = path.join(root, "migrations"), databasePath = path.join(root, "runtime.sqlite");
    const now = "2026-11-28T00:00:00.000Z";
    try {
      await copyMigrationsThrough(previousMigrations, 123);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: previousMigrations });
      try {
        previous.transaction(db => {
          db.prepare(`INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','Synthetic','p','','','','m','ACTIVE',?,?)`).run(now, now);
          const input = db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
            VALUES (?,?,'Synthetic',?,'wb',?,?,?)`);
          const internal = 'joi_result_input:legacy';
          input.run(internal, internal, 'CONSUMED', null, now, now);
          input.run('user', 'user', 'CONSUMED', null, now, now);
          input.run('joi_signal_input:one-shot', 'signal', 'PENDING', null, now, now);
          input.run('joi_stability:ghost', 'ghost', 'PENDING', internal, now, now);
          input.run('joi_harness_review:ghost', 'review', 'ROUTED', internal, now, now);
          input.run('joi_stability:user', 'user-intent', 'PENDING', 'user', now, now);
          db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
            VALUES ('ghost','joi_stability:ghost',?,1,'RECONCILE','synthetic','PENDING',?)`).run(internal, now);
          db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
            VALUES ('review-turn','joi_harness_review:ghost','wb','session','RUNNING',?,?)`).run(now, now);
          db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',epoch=1,next_check_at=? WHERE goal_input_id=?").run(now, internal);
        });
      } finally { previous.close(); }
      for (let restart = 0; restart < 2; restart++) {
        const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve('resources/migrations') });
        try {
          upgraded.transaction(db => {
            const row = (id: string) => db.prepare('SELECT status,canceled_at FROM joi_inbox_messages WHERE input_id=?').get(id);
            expect(row('joi_stability:ghost')).toMatchObject({ status: 'CONSUMED' });
            expect(typeof row('joi_stability:ghost')?.canceled_at).toBe('string');
            expect(row('joi_harness_review:ghost')).toMatchObject({ status: 'ROUTED' });
            expect(typeof row('joi_harness_review:ghost')?.canceled_at).toBe('string');
            expect(row('joi_result_input:legacy')).toEqual({ status: 'CONSUMED', canceled_at: null });
            expect(row('joi_signal_input:one-shot')).toEqual({ status: 'PENDING', canceled_at: null });
            expect(row('joi_stability:user')).toEqual({ status: 'PENDING', canceled_at: null });
            expect(db.prepare("SELECT status,receipt_kind FROM joi_goal_intents WHERE intent_id='ghost'").get()).toEqual({ status: 'FAILED', receipt_kind: 'INELIGIBLE_GOAL' });
            expect(db.prepare("SELECT status FROM joi_turns WHERE turn_id='review-turn'").get()).toEqual({ status: 'RUNNING' });
            expect(db.prepare("SELECT next_check_at,epoch FROM joi_goal_liveness WHERE goal_input_id='joi_result_input:legacy'").get()).toEqual({ next_check_at: null, epoch: 1 });
          });
        } finally { upgraded.close(); }
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("reveals only current queued goals hidden by the schema 122 archive regression", async () => {
    const root=await mkdtemp(path.join(os.tmpdir(),"joi-hidden-goals-"));
    const previousMigrations=path.join(root,"migrations"),databasePath=path.join(root,"runtime.sqlite");
    const now="2026-11-28T00:00:00.000Z",later="2026-11-28T00:03:00.000Z";
    try {
      await copyMigrationsThrough(previousMigrations,122);
      const previous=await openRuntimeDatabase({databasePath,migrationsDirectory:previousMigrations});
      try {
        previous.transaction(db=>{
          db.prepare(`INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','Synthetic','p','','','','m','ACTIVE',?,?)`).run(now,now);
          for(const id of ['current','obsolete','archived-after','closed']) {
            db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,archived_at,created_at,updated_at)
              VALUES (?,?,'Synthetic','CONSUMED','wb',?,?,?)`).run(id,id,id==='archived-after'?later:now,now,now);
            db.prepare("UPDATE joi_goal_liveness SET authority='LIVENESS',epoch=2,no_progress_count=1 WHERE goal_input_id=?").run(id);
            if(id==='closed')continue;
            const child=id+'-intent';
            db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
              VALUES (?,?,'Synthetic','PENDING','wb',?,?,?)`).run(child,child,id,later,later);
            db.prepare(`INSERT INTO joi_goal_intents(intent_id,input_id,goal_input_id,epoch,kind,fact_signature,status,created_at)
              VALUES (?,?,?,?,'RECONCILE','synthetic','PENDING',?)`).run(child,child,id,id==='obsolete'?1:2,later);
          }
        });
      } finally {previous.close();}
      for(let restart=0;restart<2;restart++) {
        const upgraded=await openRuntimeDatabase({databasePath,migrationsDirectory:path.resolve('resources/migrations')});
        try {
          expect(upgraded.transaction(db=>db.prepare(`SELECT i.input_id,i.archived_at,l.epoch,l.no_progress_count FROM joi_inbox_messages i JOIN joi_goal_liveness l ON l.goal_input_id=i.input_id ORDER BY i.input_id`).all()))
            .toEqual(['archived-after','closed','current','obsolete'].map(id=>({input_id:id,archived_at:id==='current'?null:id==='archived-after'?later:now,epoch:2,no_progress_count:0})));
        } finally {upgraded.close();}
      }
    } finally {await rm(root,{recursive:true,force:true});}
  });
  it("upgrades schema 121 preserving observation facts and epoch while discarding obsolete poll-derived counts", async () => {
    const root=await mkdtemp(path.join(os.tmpdir(),"joi-watermark-upgrade-"));
    const previousMigrations=path.join(root,"migrations"),databasePath=path.join(root,"runtime.sqlite");
    const now="2026-11-28T00:00:00.000Z";
    try {
      await copyMigrationsThrough(previousMigrations,121);
      const previous=await openRuntimeDatabase({databasePath,migrationsDirectory:previousMigrations});
      try {
        previous.transaction(db=>{
          db.prepare(`INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','Synthetic','p','','','','m','ACTIVE',?,?)`).run(now,now);
          db.prepare(`INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
            VALUES ('owed','owed','Synthetic','CONSUMED','wb',?,?)`).run(now,now);
          db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
            VALUES ('owed-history','owed','wb','owed-session','COMPLETED',?,?)`).run(now,now);
          const insert=db.prepare(`INSERT INTO work_items(work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
            VALUES (?,'wb','owed','Synthetic','{}','READ',?,?,?)`);
          insert.run('active','READY',now,now);insert.run('failed','FAILED',now,now);
          db.prepare(`UPDATE joi_goal_liveness SET epoch=7,no_progress_count=2,check_failure_count=1,business_signature='observed' WHERE goal_input_id='owed'`).run();
        });
      } finally {previous.close();}
      for(let restart=0;restart<2;restart++){
        const upgraded=await openRuntimeDatabase({databasePath,migrationsDirectory:path.resolve('resources/migrations')});
        try {
          expect(upgraded.transaction(db=>db.prepare(`SELECT epoch,no_progress_count,check_failure_count,pending_inspection_signature,work_revision FROM joi_goal_liveness WHERE goal_input_id='owed'`).get()))
            .toEqual({epoch:7,no_progress_count:0,check_failure_count:1,pending_inspection_signature:'observed',work_revision:restart});
          if(restart===0)upgraded.transaction(db=>db.prepare("UPDATE work_items SET status='RUNNING' WHERE work_id='active'").run());
        } finally {upgraded.close();}
      }
    } finally {await rm(root,{recursive:true,force:true});}
  });
  it("upgrades schema 120 with durable checks without reopening a finished goal or resetting budgets", async () => {
    const root=await mkdtemp(path.join(os.tmpdir(),"joi-liveness-upgrade-"));
    const previousMigrations=path.join(root,"migrations");
    const databasePath=path.join(root,"runtime.sqlite");
    const now="2026-11-27T00:00:00.000Z";
    try {
      await copyMigrationsThrough(previousMigrations,120);
      const previous=await openRuntimeDatabase({ databasePath,migrationsDirectory: previousMigrations });
      try {
        previous.transaction(db => {
          db.exec(`INSERT INTO workbenches(workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','Synthetic','p','','','','m','ACTIVE','${now}','${now}');
            INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
            VALUES ('open','open','Synthetic','CONSUMED','wb','${now}','${now}'),('finished','finished','Synthetic','CONSUMED','wb','${now}','${now}');
            UPDATE joi_inbox_messages SET turn_failure_count=5,turn_retry_epoch=3 WHERE input_id='open';
            INSERT INTO joi_harness_maps(goal_input_id,workbench_id,status,revision,continuation_allowance,continuation_used,created_at,updated_at)
            VALUES ('open','wb','ACTIVE',7,8,6,'${now}','${now}');
            INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
            VALUES ('finished-turn','finished','wb','finished-session','COMPLETED','${now}','${now}');
            INSERT INTO joi_turn_completions(input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at)
            VALUES ('finished','finished-turn','DIRECT_ANSWER','Synthetic','${now}','${now}');
            INSERT INTO joi_inbox_messages(input_id,idempotency_key,body,status,workbench_id,goal_input_id,created_at,updated_at)
            VALUES ('joi_recovery:goal:open:work:source:a2','work_recovery:source:2','Synthetic','CONSUMED','wb','open','${now}','${now}');`);
        });
      } finally { previous.close(); }
      for (let restart=0;restart<2;restart++) {
        const upgraded=await openRuntimeDatabase({ databasePath,migrationsDirectory: path.resolve("resources/migrations") });
        try {
          const clock=new TestClock(now);clock.advance(180_000);
          const store=new SqliteGoalLivenessStore(upgraded);
          await new GoalLivenessComponent({ store,gate: { hasReadySource: () => Promise.resolve(true) } })
            .update({ now: clock.now(),clock,tickId: 1 });
          expect(await store.load("finished",clock.now().toISOString())).toMatchObject({ policyClass: "FINISHED",detailedState: "COMPLETED" });
          expect(upgraded.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM joi_inbox_messages WHERE goal_input_id='finished'").get()?.count)).toBe(0);
          expect(upgraded.transaction(db => db.prepare("SELECT turn_failure_count,turn_retry_epoch FROM joi_inbox_messages WHERE input_id='open'").get()))
            .toMatchObject({ turn_failure_count: 5,turn_retry_epoch: 3 });
          expect(upgraded.transaction(db => db.prepare("SELECT continuation_allowance,continuation_used FROM joi_harness_maps WHERE goal_input_id='open'").get()))
            .toMatchObject({ continuation_allowance: 8,continuation_used: 6 });
          expect(upgraded.transaction(db => db.prepare("SELECT receipt_kind,status FROM joi_goal_intents WHERE input_id='joi_recovery:goal:open:work:source:a2'").get()))
            .toMatchObject({ receipt_kind: "NO_ACTION",status: "FAILED" });
          expect(upgraded.transaction(db => db.prepare("SELECT COUNT(*) AS count FROM joi_goal_intents WHERE goal_input_id='open' AND status='PENDING'").get()?.count)).toBe(1);
        } finally { upgraded.close(); }
      }
    } finally { await rm(root,{ recursive: true,force: true }); }
  });
  it("upgrades populated goal maps without changing stored paths or remaining continuation allowance", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-depth-upgrade-"));
    const previousMigrations = path.join(root, "migrations");
    const databasePath = path.join(root, "runtime.sqlite");
    try {
      await copyMigrationsThrough(previousMigrations, 112);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: previousMigrations });
      try {
        previous.transaction(db => db.exec(`INSERT INTO workbenches
          (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
          VALUES ('wb','Fixture','p','','','','m','ACTIVE','now','now');
          INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES ('goal','goal','Fixture','CONSUMED','wb','now','now'), ('legacy','legacy','Fixture','CONSUMED','wb','now','now');
          INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES ('goal-turn','goal','wb','goal-session','COMPLETED','now','now');
          INSERT INTO joi_harness_maps (goal_input_id,workbench_id,revision,continuation_allowance,created_at,updated_at)
          VALUES ('goal','wb',7,2,'now','now'), ('legacy','wb',3,32,'now','now');
          INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,status,created_at,updated_at)
          VALUES ('legacy-path','legacy',32,'Fixture','CLOSED','now','now');
          WITH RECURSIVE layers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM layers WHERE n<102)
          INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,created_at,updated_at)
          SELECT 'path-'||n,'goal',n,'Fixture','now','now' FROM layers WHERE n<>2;
          INSERT INTO work_items (work_id,workbench_id,input_id,title,intent_json,access_mode,status,created_at,updated_at)
          VALUES ('duplicate-work','wb','goal','Fixture','{}','READ','COMPLETED','now','now');
          UPDATE joi_harness_paths SET work_id='duplicate-work' WHERE path_id='path-102';
          INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,work_id,created_at,updated_at)
          VALUES ('old-work-link','goal',2,'Fixture','duplicate-work','now','now');`));
      } finally { previous.close(); }

      const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        upgraded.transaction(db => {
          expect(db.prepare(`SELECT goal_input_id,revision, desktop_retired_through_layer, continuation_allowance, continuation_used
            FROM joi_harness_maps ORDER BY goal_input_id`).all()).toEqual([
              { goal_input_id: "goal", revision: 7, desktop_retired_through_layer: 1, continuation_allowance: 2, continuation_used: 101 },
              { goal_input_id: "legacy", revision: 3, desktop_retired_through_layer: 0, continuation_allowance: 32, continuation_used: 31 },
            ]);
          expect(db.prepare("SELECT COUNT(*) AS n FROM joi_harness_paths").get()).toEqual({ n: 103 });
          expect(db.prepare("SELECT layer,status FROM joi_harness_paths WHERE path_id='legacy-path'").get()).toEqual({ layer: 32, status: "CLOSED" });
          expect(db.prepare("SELECT planned_layer FROM work_items WHERE work_id='duplicate-work'").get()).toEqual({ planned_layer: null });
          expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
      } finally { upgraded.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("keeps existing map identity and business revision when adding paged read versions", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-read-upgrade-"));
    const previousMigrations = path.join(root, "migrations");
    const databasePath = path.join(root, "runtime.sqlite");
    try {
      await copyMigrationsThrough(previousMigrations, 108);
      const previous = await openRuntimeDatabase({ databasePath, migrationsDirectory: previousMigrations });
      try {
        expect(previous.inspect().schemaVersion).toBe(108);
        previous.transaction(db => db.exec(`INSERT INTO workbenches
          (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
          VALUES ('wb','Fixture','p','','','','m','ACTIVE','now','now');
          INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES ('goal','goal','Fixture','CONSUMED','wb','now','now');
          INSERT INTO joi_harness_maps (goal_input_id,workbench_id,revision,created_at,updated_at)
          VALUES ('goal','wb',7,'now','now');
          INSERT INTO joi_harness_paths (path_id,goal_input_id,layer,title,created_at,updated_at)
          VALUES ('path','goal',1,'Fixture','now','now');`));
      } finally { previous.close(); }
      const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
      try {
        upgraded.transaction(db => {
          const read = db.prepare("SELECT revision, detail_revision, path_order_revision FROM joi_harness_maps WHERE goal_input_id='goal'");
          expect(read.get()).toEqual({ revision: 7, detail_revision: 0, path_order_revision: 0 });
          expect(db.prepare("SELECT path_id FROM joi_harness_paths WHERE goal_input_id='goal'").get()).toEqual({ path_id: "path" });
          db.exec("UPDATE joi_harness_paths SET layer=2 WHERE path_id='path'");
          expect(read.get()).toEqual({ revision: 7, detail_revision: 1, path_order_revision: 1 });
        });
      } finally { upgraded.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([104,105])("ASK-01/06/10 upgrades draft Ask schema %i alongside parent history migrations", async draftVersion => {
    const root = await mkdtemp(path.join(os.tmpdir(),"joi-ask-upgrade-"));
    const previousMigrations = path.join(root,"migrations"),databasePath = path.join(root,"runtime.sqlite");
    try {
      await copyMigrationsThrough(previousMigrations,103);
      await copyFile(path.resolve("resources/migrations/107_user_questions.sql"),path.join(previousMigrations,"104_user_questions.sql"));
      const previous = await openRuntimeDatabase({ databasePath,migrationsDirectory:previousMigrations });
      try {
        expect(previous.inspect().schemaVersion).toBe(104);
        previous.transaction(db => db.exec(`
          INSERT INTO workbenches
            (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','W','p','','','','m','ACTIVE','now','now');
          INSERT INTO conversations(conversation_id,workbench_id,title,updated_at) VALUES ('chat','wb','Chat','now');
          INSERT INTO conversation_turns(turn_id,conversation_id,request_id,body,config_json,status,created_at,question_recovery_context)
            VALUES ('source','chat','source','Original','{}','INTERRUPTED','now',NULL),
              ('retry','chat','question_resume_source','Recovery','{}','QUEUED','now','Private recovery context');
          INSERT INTO user_questions(question_id,scope_kind,scope_id,owner_id,parent_turn_id,version,status,delivery,payload_json)
            VALUES ('old','CONVERSATION','chat','source','source',1,'ACTIVE','INTERRUPTED','{}');
        `));
      } finally { previous.close(); }
      if (draftVersion === 105) {
        await copyFile(path.resolve("resources/migrations/108_question_recovery_lifecycle.sql"),path.join(previousMigrations,"105_question_recovery_lifecycle.sql"));
        const previousRecovery = await openRuntimeDatabase({ databasePath,migrationsDirectory:previousMigrations });
        try { expect(previousRecovery.inspect().schemaVersion).toBe(105); } finally { previousRecovery.close(); }
      }
      const upgraded = await openRuntimeDatabase({ databasePath,migrationsDirectory:path.resolve("resources/migrations") });
      try {
        expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
        upgraded.transaction(db => {
          expect(db.prepare("SELECT filename FROM schema_migrations WHERE version >= 104 ORDER BY version").all().map(row => row.filename)).toEqual([
            "104_historical_memory.sql","105_historical_preference_order.sql","106_goal_evidence_reads.sql",
            "107_user_questions.sql","108_question_recovery_lifecycle.sql","109_large_goal_reads.sql",
            "110_routine_execution_sequence.sql","111_historical_memory_settlements.sql","112_codex_subscription_model_source.sql",
            "113_goal_route_depth.sql","114_workbench_result_history.sql", "115_antigravity_subscription_model_source.sql",
            "116_method_learning_source_identity.sql","117_method_learning_decision_fragments.sql","118_method_learning_phase_and_cohorts.sql",
            "119_goal_continuation_progress.sql","120_partner_run_supervision.sql","121_joi_goal_liveness.sql","122_goal_control_watermarks.sql","123_reveal_reactivated_goals.sql","124_exclude_internal_goal_roots.sql","125_goal_idle_and_recovery.sql","126_effective_work_brief_receipts.sql","127_goal_requirement_scope_repair_receipts.sql","128_statistics_projection_version.sql","129_automation_goal_titles.sql","130_conversation_followups.sql","131_conversation_subagent_artifacts.sql","132_joi_leader_directions.sql","133_leader_execution_receipts.sql","134_goal_reply_history.sql",
            "135_work_planned_layer.sql","136_goal_reply_work.sql","137_goal_interjections.sql","138_goal_completion_receipts.sql","139_goal_obligation_governance.sql","140_joi_turn_failure_reason.sql",
            "141_full_turn_completions.sql", "142_desktop_chat.sql", "143_result_publication.sql", "144_supplement_files.sql",
            "145_desktop_titles.sql", "146_desktop_deliveries.sql", "147_group_mail.sql", "148_routine_first_goal.sql", "149_remote_letters.sql", "150_feishu_letters.sql", "151_feishu_self_service.sql", "152_letter_key_copy.sql", "153_mail_draft_files.sql", "154_writer_sessions.sql", "155_feishu_bot_authorizations.sql", "156_feishu_conversation.sql",
            "157_group_profile_attachments.sql", "158_feishu_forwards.sql", "159_desktop_reply_transcripts.sql", "160_reply_exports.sql",
          ]);
          expect(db.prepare("SELECT question_recovery_source_turn_id,status,question_recovery_context FROM conversation_turns WHERE turn_id='retry'").get())
            .toEqual({ question_recovery_source_turn_id:"source",status:"QUEUED",question_recovery_context:"Private recovery context" });
          db.exec(`INSERT INTO user_questions(question_id,scope_kind,scope_id,owner_id,parent_turn_id,version,status,delivery,payload_json)
            VALUES ('new','CONVERSATION','chat','retry','retry',1,'ACTIVE','PENDING','{}')`);
          expect(db.prepare("SELECT question_id,delivery FROM user_questions ORDER BY sequence").all())
            .toEqual([{ question_id:"old",delivery:"INTERRUPTED" },{ question_id:"new",delivery:"PENDING" }]);
          expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
      } finally { upgraded.close(); }
    } finally { await rm(root,{ recursive:true,force:true }); }
  });

  it("HIST-07 finds published results that predate the historical memory tables", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(),"joi-published-history-upgrade-"));
    const previousMigrations = path.join(root,"migrations"),databasePath = path.join(root,"runtime.sqlite");
    try {
      await copyMigrationsThrough(previousMigrations,103);
      const previous = await openRuntimeDatabase({ databasePath,migrationsDirectory: previousMigrations });
      try {
        previous.transaction(db => db.exec(`INSERT INTO workbenches
          (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
          VALUES ('wb','W','p','','','','m','ACTIVE','2026-11-01','2026-11-01');
          INSERT INTO joi_inbox_messages (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at)
          VALUES ('legacy','legacy','Older task','CONSUMED','wb','2026-11-01','2026-11-01');
          INSERT INTO joi_turns (turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
          VALUES ('turn','legacy','wb','session','COMPLETED','2026-11-01','2026-11-01');
          INSERT INTO joi_turn_completions (input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at)
          VALUES ('legacy','turn','DIRECT_ANSWER','Saved legacy answer','2026-11-01','2026-11-01')`));
      } finally { previous.close(); }

      const upgraded = await openRuntimeDatabase({ databasePath,migrationsDirectory: path.resolve("resources/migrations") });
      try {
        const history = new SqliteHistoricalMemoryStore(upgraded);
        expect(history.entries("workbench","wb")).toEqual([]);
        const page = history.listPublishedResults("wb",20);
        const result = page?.items[0];
        expect(page?.items).toHaveLength(1);
        expect(result).toMatchObject({ title: "Older task",completedAt: "2026-11-01",status: "COMPLETED" });
        expect(history.readEvidence("wb",`result:${result?.resultId ?? ""}`,0,100,"conclusion")?.text).toBe("Saved legacy answer");
        upgraded.transaction(db => {
          expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger' AND tbl_name='joi_turn_completions'").get()?.n).toBe(5);
          expect(db.prepare("SELECT count(*) AS n FROM joi_goal_result_history WHERE goal_input_id='legacy'").get()?.n).toBe(1);
          db.prepare("UPDATE joi_turn_completions SET completion_summary=? WHERE input_id='legacy'").run("a".repeat(4101));
          expect(() => db.exec("UPDATE joi_turn_completions SET completion_summary='   ' WHERE input_id='legacy'")).toThrow();
          expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
      } finally { upgraded.close(); }
    } finally { await rm(root,{ recursive: true,force: true }); }
  });

  it("HIST-04 preserves the preference order when upgrading existing historical memory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(),"joi-preference-upgrade-"));
    const previousMigrations = path.join(root,"migrations"),databasePath = path.join(root,"runtime.sqlite");
    try {
      await copyMigrationsThrough(previousMigrations,104);
      const previous = await openRuntimeDatabase({ databasePath,migrationsDirectory: previousMigrations });
      let oldSourceId: string;
      try {
        oldSourceId = previous.transaction(db => {
          db.exec(`INSERT INTO workbenches
            (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
            VALUES ('wb','W','p','','','','m','ACTIVE','2026-11-01','2026-11-01')`);
          const addSource = (id: string, at: string, text: string) => {
            db.prepare(`INSERT INTO joi_inbox_messages
              (input_id,idempotency_key,body,status,workbench_id,created_at,updated_at) VALUES (?,?,?,'CONSUMED','wb',?,?)`)
              .run(id,id,`global preference[verbosity]: ${text}`,at,at);
            db.prepare(`INSERT INTO joi_turns(turn_id,input_id,workbench_id,session_id,status,created_at,updated_at)
              VALUES (?,?,'wb','session','COMPLETED',?,?)`).run(id,id,at,at);
            db.prepare(`INSERT INTO joi_turn_completions(input_id,turn_id,outcome_kind,completion_summary,completed_at,updated_at)
              VALUES (?,?,'DIRECT_ANSWER',?,?,?)`).run(id,id,text,at,at);
            const sourceId = `historical-${id}`;
            db.prepare(`INSERT INTO historical_memory_sources VALUES (?,'wb','direct',?,?,?)`)
              .run(sourceId,id,JSON.stringify([id,0,at]),at);
            return sourceId;
          };
          const oldest = addSource("old","2026-11-01","detailed");
          const latest = addSource("new","2026-11-02","concise");
          db.prepare("INSERT INTO historical_memories VALUES ('joi','local',1,?)")
            .run(JSON.stringify([{ section: "preferences",key: "verbosity",text: "concise",source: latest }]));
          return oldest;
        });
      } finally { previous.close(); }
      const upgraded = await openRuntimeDatabase({ databasePath,migrationsDirectory: path.resolve("resources/migrations") });
      try {
        const history = new SqliteHistoricalMemoryStore(upgraded);
        const older = history.loadUpdate(oldSourceId,"joi");
        if (older?.explicitPreferences === undefined) throw new Error("Missing pending preference");
        expect(history.commit(older,older.explicitPreferences)).toBe(true);
        expect(history.entries("joi","local").map(entry => entry.text)).toEqual(["concise"]);
      } finally { upgraded.close(); }
    } finally { await rm(root,{ recursive: true,force: true }); }
  });

  it("preserves the ordering and identity of existing queued writers during the admission upgrade", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(),"joi-admission-upgrade-"));
    const previousMigrations = path.join(root,"migrations"),databasePath = path.join(root,"runtime.sqlite");
    await copyMigrationsThrough(previousMigrations,101);
    const previous = await openRuntimeDatabase({ databasePath,migrationsDirectory: previousMigrations });
    previous.transaction(db => db.exec(`INSERT INTO workspace_write_waiters(work_id,workspace_ref,root_key,generation)
      VALUES ('first','workspace','C:/repo',3),('second','workspace','C:/repo',5)`));
    previous.close();
    const upgraded = await openRuntimeDatabase({ databasePath,migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.transaction(db => db.prepare("SELECT work_id,generation,access_mode FROM workspace_write_waiters ORDER BY sequence").all()))
        .toEqual([{ work_id: "first",generation: 3,access_mode: "WRITE" },{ work_id: "second",generation: 5,access_mode: "WRITE" }]);
      expect(upgraded.transaction(db => db.prepare("PRAGMA foreign_key_check").all())).toEqual([]);
    } finally { upgraded.close();await rm(root,{ recursive: true,force: true }); }
  });
  it("PI-SESSION-05/16 preserves projections while blocking legacy session readers after upgrade", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-pi-schema-boundary-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 99);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    oldDatabase.transaction(connection => {
      connection.exec(`INSERT INTO workbenches
        (workbench_id,name,persona_revision_id,persona_summary,scope_summary,project_label,memory_namespace_id,status,created_at,updated_at)
        VALUES ('wb','W','p','','','','m','ACTIVE','now','now')`);
      connection.prepare(`INSERT INTO joi_session_messages(message_id,session_id,workbench_id,sequence,message_json,created_at)
        VALUES ('legacy','s','wb',0,?,'now')`).run(JSON.stringify({ messages: [{ role: "user", content: "Preserved source" }] }));
    });
    oldDatabase.close();
    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.transaction(connection => connection.prepare("SELECT message_json FROM joi_reasoning_projections WHERE message_id='legacy'").get())).toMatchObject({ message_json: expect.stringContaining("Preserved source") as unknown });
      for (const name of ["joi_session_messages", "partner_instance_messages", "conversation_execution_sessions"]) {
        expect(() => upgraded.transaction(connection => connection.prepare(`SELECT * FROM ${name}`).all())).toThrow(/no such table/u);
      }
      expect(upgraded.transaction(connection => connection.prepare("PRAGMA foreign_key_check").all())).toEqual([]);
    } finally { upgraded.close(); await rm(root, { force: true, recursive: true }); }
  });
  it("moves an unresolved derived question onto its original goal and creates a versioned gate", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-goal-gate-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 57);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-09-18T10:00:00.000Z";
    oldDatabase.transaction((connection) => connection.prepare(`INSERT INTO joi_inbox_messages
      (input_id, idempotency_key, body, status, goal_input_id, clarification_reason_code, clarification_prompt, created_at, updated_at)
      VALUES ('legacy-goal', 'legacy-goal-key', 'goal', 'CONSUMED', NULL, NULL, NULL, ?, ?),
             ('legacy-derived', 'legacy-derived-key', 'review', 'CLARIFICATION_REQUIRED', 'legacy-goal',
              'question_required', '还需要哪个地区？', ?, ?)`)
      .run(now, now, now, now));
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      expect(upgraded.transaction((connection) => connection.prepare(`SELECT input_id, status, clarification_reason_code, clarification_prompt
        FROM joi_inbox_messages WHERE input_id IN ('legacy-goal', 'legacy-derived') ORDER BY input_id`).all())).toEqual([
        { clarification_prompt: null, clarification_reason_code: null, input_id: "legacy-derived", status: "CONSUMED" },
        { clarification_prompt: "还需要哪个地区？", clarification_reason_code: "question_required", input_id: "legacy-goal", status: "CLARIFICATION_REQUIRED" },
      ]);
      expect(upgraded.transaction((connection) => connection.prepare(`SELECT goal_input_id, question_id, question_version, status
        FROM joi_goal_execution_gates`).get())).toEqual({
        goal_input_id: "legacy-goal",
        question_id: "goal_question:legacy-goal:v1",
        question_version: 1,
        status: "WAITING_INPUT",
      });
      const repository = new SqliteJoiInboxRepository(upgraded, new TestClock(now));
      await expect(repository.clarify("legacy-goal", {
        expectedQuestionId: "goal_question:legacy-goal:v1",
        expectedQuestionVersion: 1,
        text: "华东",
      })).resolves.toMatchObject({ inputId: "legacy-goal", status: "ROUTED" });
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("repairs evolution evidence state without re-sampling settled history", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-evolution-repair-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 60);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    // 059 stamped every then-existing goal as unsampled at the instant it ran. The repair has to use
    // that same instant as its boundary rather than a hardcoded date, so read it back.
    const appliedAt = (oldDatabase.transaction((connection) => connection.prepare(
      "SELECT applied_at FROM schema_migrations WHERE version = 59").get()) as { applied_at: string }).applied_at;
    const before = "2026-08-01T00:00:00.000Z";
    const after = new Date(Date.parse(appliedAt) + 3_600_000).toISOString();
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO workbenches
        (workbench_id, name, persona_revision_id, persona_summary, scope_summary, project_label, memory_namespace_id, status, created_at, updated_at)
        VALUES ('wb', 'W', 'wb', '', '', '', 'wb', 'ACTIVE', ?, ?)`).run(before, before);
      const insertGoal = connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, workbench_id, canceled_at, created_at, updated_at)
        VALUES (?, ?, 'private', 'CONSUMED', 'wb', ?, ?, ?)`);
      // Settled before the migration: stays unsampled, per "固定基线且不采样" and zero historical replay.
      insertGoal.run("settled", "settled", null, before, before);
      // Revoked after it: its whole outcome landed post-migration, so 059's blanket exclusion was wrong.
      insertGoal.run("in-flight", "in-flight", after, before, after);
      // Revoked before the migration too: it stays unsampled, but its map is closed all the same,
      // because map clearing keys off the revocation rather than the sampling boundary.
      insertGoal.run("revoked", "revoked", before, before, before);
      insertGoal.run("pinned", "pinned", null, before, before);
      connection.prepare(`INSERT INTO evolution_goal_pins (goal_id, workbench_id, revision_id, eligible)
        VALUES ('settled', 'wb', NULL, 0), ('in-flight', 'wb', NULL, 0),
               ('revoked', 'wb', NULL, 0), ('pinned', 'wb', 'rev-1', 0)`).run();
      connection.prepare(`INSERT INTO joi_harness_maps
        (goal_input_id, workbench_id, destination, status, created_at, updated_at)
        VALUES ('settled', 'wb', '产出定稿', 'ACTIVE', ?, ?), ('in-flight', 'wb', '产出定稿', 'ACTIVE', ?, ?),
               ('revoked', 'wb', '产出定稿', 'ACTIVE', ?, ?)`).run(before, before, before, before, before, before);
      connection.prepare(`INSERT INTO evolution_evidence
        (goal_id, workbench_id, revision_id, outcome, observed_at) VALUES ('settled', 'wb', NULL, 'VERIFIED', ?)`).run(before);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT goal_id, eligible FROM evolution_goal_pins ORDER BY goal_id").all())).toEqual([
        // Still in flight at 059, so its outcome postdates the migration and is observable.
        { eligible: 1, goal_id: "in-flight" },
        // Already bound to a real revision: first bind wins, so it stays attributable to that strategy.
        { eligible: 0, goal_id: "pinned" },
        { eligible: 0, goal_id: "revoked" },
        { eligible: 0, goal_id: "settled" },
      ]);
      // Revoked goals close their map at the revocation instant; a goal that was merely settled
      // before the migration keeps its ACTIVE map, which the ordinary review path still owns.
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT goal_input_id, status, cleared_at, feedback_recorded_at FROM joi_harness_maps ORDER BY goal_input_id").all())).toEqual([
        { cleared_at: after, feedback_recorded_at: after, goal_input_id: "in-flight", status: "CLEARED" },
        { cleared_at: before, feedback_recorded_at: before, goal_input_id: "revoked", status: "CLEARED" },
        { cleared_at: null, feedback_recorded_at: null, goal_input_id: "settled", status: "ACTIVE" },
      ]);
      // classified_at separates the idempotence guard from observed_at, which drives the verdict
      // window; existing rows are backfilled so nothing is re-sampled spuriously.
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT outcome, observed_at, classified_at FROM evolution_evidence WHERE goal_id = 'settled'").get()))
        .toEqual({ classified_at: before, observed_at: before, outcome: "VERIFIED" });
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("recovers legacy crash-loop parking without reclassifying real user cancellations", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-input-failure-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 39);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-20T05:06:00.000Z";
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, canceled_at, created_at, updated_at)
        VALUES ('legacy-parked', 'legacy-parked-key', 'parked', 'CONSUMED', ?, ?, ?),
               ('user-canceled', 'user-canceled-key', 'canceled', 'CONSUMED', ?, ?, ?)`).run(now, now, now, now, now, now);
      const insertTurn = connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, session_id, status, created_at, updated_at) VALUES (?, 'legacy-parked', ?, 'FAILED', ?, ?)`);
      for (let index = 0; index < 8; index += 1) insertTurn.run(`turn-${String(index)}`, `session-${String(index)}`, now, now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      const rows = upgraded.transaction((connection) => connection.prepare(`SELECT input_id, canceled_at, failed_at,
        failure_count, failure_reason_code FROM joi_inbox_messages ORDER BY input_id`).all());
      expect(rows).toEqual([
        { canceled_at: null, failed_at: now, failure_count: 8, failure_reason_code: "legacy_scheduler_failure", input_id: "legacy-parked" },
        { canceled_at: now, failed_at: null, failure_count: null, failure_reason_code: null, input_id: "user-canceled" },
      ]);
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("preserves the historical 041 repair and removes its ownership index in 045", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workspace-ownership-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 40);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const clock = new TestClock();
    const ids = new TestIds();
    const registry = new WorkbenchRegistryService({ clock, ids, repository: new LegacyLifeStoreAdapter(oldDatabase) });
    const first = await registry.create({ name: "第一个", personaSummary: "private", projectLabel: "工程一", scopeSummary: "范围一" });
    const second = await registry.create({ name: "第二个", personaSummary: "private", projectLabel: "工程二", scopeSummary: "范围二" });
    const now = "2026-08-21T06:00:00.000Z";
    oldDatabase.transaction((connection) => connection.prepare(`INSERT INTO workbench_workspace_roots
      (workspace_ref, root_path, created_at, updated_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`)
      .run(`workbench_workspace:${first.workbenchId}`, "/legacy/shared", now, now, `workbench_workspace:${second.workbenchId}`, "/legacy/shared", now, now));
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      const facts = upgraded.transaction((connection) => ({
        bindings: connection.prepare(`SELECT workbench_id, kind, status FROM workbench_workspace_bindings
          WHERE workbench_id IN (?, ?) ORDER BY workbench_id`).all(first.workbenchId, second.workbenchId),
        outbox: connection.prepare(`SELECT outbox_id, kind, payload_json FROM outbox
          WHERE outbox_id = ?`).get(`workbench_workspace_repair_041:${second.workbenchId}`),
        roots: connection.prepare(`SELECT workspace_ref, root_path FROM workbench_workspace_roots
          WHERE root_path = '/legacy/shared'`).all(),
      }));
      expect(facts.roots).toEqual([{ root_path: "/legacy/shared", workspace_ref: `workbench_workspace:${first.workbenchId}` }]);
      expect(facts.bindings).toEqual([
        { kind: "MANAGED", status: "PROVISIONING", workbench_id: first.workbenchId },
        { kind: "MANAGED", status: "PROVISIONING", workbench_id: second.workbenchId },
      ]);
      expect(facts.outbox).toMatchObject({
        kind: "workbench.workspace.provision",
        outbox_id: `workbench_workspace_repair_041:${second.workbenchId}`,
        payload_json: JSON.stringify({ workbenchId: second.workbenchId, workspaceRef: `workbench_workspace:${second.workbenchId}` }),
      });
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT 1 FROM pragma_index_list('workbench_workspace_roots') WHERE name = 'idx_workbench_workspace_roots_root_path'",
      ).get())).toBeUndefined();
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT 1 FROM pragma_index_list('workbench_workspace_roots') WHERE name = 'idx_workbench_workspace_roots_path'",
      ).get())).toEqual({ 1: 1 });
      upgraded.transaction((connection) => connection.prepare(`INSERT INTO workbench_workspace_roots
        (workspace_ref, root_path, created_at, updated_at) VALUES (?, '/legacy/shared', ?, ?)`)
        .run(`workbench_workspace:${second.workbenchId}`, now, now));
      expect(upgraded.transaction((connection) => connection.prepare(`SELECT COUNT(*) AS count
        FROM workbench_workspace_roots WHERE root_path = '/legacy/shared'`).get())).toEqual({ count: 2 });
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("renames the 037 context schema to Workbench without losing rows or stable ids", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-workbench-terminology-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 37);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-06T15:00:00.000Z";
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO avatars
        (avatar_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
         memory_namespace_id, status, created_at, updated_at)
        VALUES ('context-038', '发布台', 'persona-038', 'summary', 'scope', 'project',
                'memory-038', 'ACTIVE', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, clarification_reason_code, avatar_id, created_at, updated_at)
        VALUES ('goal-038', 'key-038', 'goal', 'CLARIFICATION_REQUIRED',
                'avatar_workspace_not_ready', 'context-038', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_harness_maps
        (goal_input_id, avatar_id, destination, status, revision, reviewed_revision, created_at, updated_at)
        VALUES ('goal-038', 'context-038', 'ship', 'ACTIVE', 1, 0, ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_harness_decisions
        (decision_id, goal_input_id, kind, summary, detail, created_at)
        VALUES ('decision-038', 'goal-038', 'AVATAR_REFINE', 'narrow scope', '', ?)`).run(now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      const facts = upgraded.transaction((connection) => ({
        decision: connection.prepare("SELECT kind FROM joi_harness_decisions WHERE decision_id = 'decision-038'").get(),
        foreignKeys: connection.prepare("PRAGMA foreign_key_check").all(),
        inbox: connection.prepare("SELECT clarification_reason_code, workbench_id FROM joi_inbox_messages WHERE input_id = 'goal-038'").get(),
        oldNamedObjects: connection.prepare("SELECT name FROM sqlite_master WHERE lower(name) LIKE '%avatar%' ORDER BY name").all(),
        outbox: connection.prepare("SELECT outbox_id, kind, payload_json FROM outbox WHERE outbox_id = 'avatar_workspace_provision:context-038'").get(),
        workbench: connection.prepare("SELECT workbench_id, name FROM workbenches WHERE workbench_id = 'context-038'").get(),
      }));
      expect(facts).toEqual({
        decision: { kind: "WORKBENCH_REFINE" },
        foreignKeys: [],
        inbox: { clarification_reason_code: "workbench_workspace_not_ready", workbench_id: "context-038" },
        oldNamedObjects: [],
        outbox: {
          kind: "workbench.workspace.provision",
          outbox_id: "avatar_workspace_provision:context-038",
          payload_json: '{"workspaceRef":"avatar_workspace:context-038","workbenchId":"context-038"}',
        },
        workbench: { name: "发布台", workbench_id: "context-038" },
      });
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("backfills historical goals into cleared harness maps and leaves live goals untouched", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-harness-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 36);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-05T09:00:00.000Z";
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO avatars
        (avatar_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
         memory_namespace_id, status, created_at, updated_at)
        VALUES ('workbench-harness', 'A', 'persona-harness', 'summary', 'scope', 'project',
                'memory-harness', 'ACTIVE', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, avatar_id, created_at, updated_at)
        VALUES ('goal-history', 'key-history', 'done goal', 'CONSUMED', 'workbench-harness', ?, ?),
               ('goal-live', 'key-live', 'live goal', 'ROUTED', 'workbench-harness', ?, ?),
               ('joi_result_input:goal:goal-history', 'key-history-synthetic', 'synthetic', 'CONSUMED', 'workbench-harness', ?, ?)`)
        .run(now, now, now, now, now, now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      const maps = upgraded.transaction((connection) => connection.prepare(`
        SELECT goal_input_id, status, feedback_recorded_at IS NOT NULL AS feedback_done
          FROM joi_harness_maps ORDER BY goal_input_id`).all());
      expect(maps).toEqual([
        { goal_input_id: "goal-history", status: "CLEARED", feedback_done: 1 },
      ]);
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("reconciles already-consumed legacy result inputs into a deletable goal outcome", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-goal-outcome-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 35);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-05T07:00:00.000Z";
    const partner = await new PartnerRegistryService({
      clock: new TestClock(now), ids: new TestIds(), repository: new SqlitePartnerRegistryRepository(oldDatabase),
    }).add({ capabilities: [], displayName: "旧搭档", kind: "local-pi", skills: [], tools: [] });
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO avatars
        (avatar_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
         memory_namespace_id, status, created_at, updated_at)
        VALUES ('workbench-outcome', 'A', 'persona-outcome', 'summary', 'scope', 'project',
                'memory-outcome', 'ACTIVE', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, avatar_id, created_at, updated_at)
        VALUES ('goal-outcome', 'key-outcome', 'legacy goal', 'CONSUMED', 'workbench-outcome', ?, ?),
               ('joi_result_input:legacy-event', 'key-legacy-result', 'legacy result', 'CONSUMED', 'workbench-outcome', ?, ?)`)
        .run(now, now, now, now);
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, avatar_id, session_id, status, created_at, updated_at)
        VALUES ('turn-outcome', 'goal-outcome', 'workbench-outcome', 'session-outcome', 'COMPLETED', ?, ?)`)
        .run(now, now);
      connection.prepare(`INSERT INTO dispatch_plans
        (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
        VALUES ('plan-outcome', 'turn-outcome', '{"workIds":["work-outcome"]}', '[]', ?)`).run(now);
      connection.prepare(`INSERT INTO work_items
        (work_id, avatar_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-outcome', 'workbench-outcome', 'goal-outcome', 'legacy work', '{}', 'READ', 'COMPLETED', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO dispatch_attempts
        (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
        VALUES ('attempt-outcome', 'plan-outcome', 'work-outcome', ?, 1, 'action-outcome', 'COMPLETED', ?, ?)`)
        .run(partner.partnerRevisionId, now, now);
      connection.prepare(`INSERT INTO partner_runs
        (run_id, dispatch_attempt_id, action_id, avatar_id, work_id, partner_revision_id, kind, external_run_id, status, created_at, updated_at)
        VALUES ('run-outcome', 'attempt-outcome', 'action-outcome', 'workbench-outcome', 'work-outcome', ?, 'LOCAL_PI', 'local:outcome', 'COMPLETED', ?, ?)`)
        .run(partner.partnerRevisionId, now, now);
      connection.prepare("INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES ('body-outcome', 'private', ?)").run(now);
      connection.prepare(`INSERT INTO work_results
        (result_id, run_id, action_id, avatar_id, work_id, partner_revision_id, status, summary, body_ref,
         artifacts_json, is_late, is_authoritative, created_at)
        VALUES ('result-outcome', 'run-outcome', 'action-outcome', 'workbench-outcome', 'work-outcome', ?,
                'COMPLETED', 'legacy summary', 'body-outcome', '[]', 0, 1, ?)`).run(partner.partnerRevisionId, now);
      connection.prepare("INSERT INTO work_result_verifications (result_id, status, created_at) VALUES ('result-outcome', 'NOT_REQUIRED', ?)").run(now);
      connection.prepare(`INSERT INTO partner_result_events
        (event_id, run_id, avatar_id, work_id, partner_revision_id, status, created_at, consumed_at, input_id)
        VALUES ('legacy-event', 'run-outcome', 'workbench-outcome', 'work-outcome', ?, 'COMPLETED', ?, ?, 'joi_result_input:legacy-event')`)
        .run(partner.partnerRevisionId, now, now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.transaction((connection) => connection.prepare(`SELECT s.revision, s.synthesized_revision,
        o.completion_summary FROM joi_goal_result_sets s JOIN joi_goal_outcomes o ON o.input_id = s.original_input_id
        WHERE s.original_input_id = 'goal-outcome'`).get())).toEqual({
        completion_summary: "历史工作已完成；Agent 结果可在工作台详情中查看。", revision: 1, synthesized_revision: 1,
      });
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("backfills a deterministic historical Work goal binding and rejects new unbound Work", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-work-goal-binding-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 33);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-05T08:00:00.000Z";
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO avatars
        (avatar_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
         memory_namespace_id, status, created_at, updated_at)
        VALUES ('workbench-binding', 'A', 'persona-binding', 'summary', 'scope', 'project',
                'memory-binding', 'ACTIVE', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, avatar_id, created_at, updated_at)
        VALUES ('input-binding', 'idem-binding', 'private request', 'ROUTED', 'workbench-binding', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, avatar_id, session_id, status, created_at, updated_at)
        VALUES ('turn-binding', 'input-binding', 'workbench-binding', 'session-binding', 'COMPLETED', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO dispatch_plans
        (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
        VALUES ('plan-binding', 'turn-binding', '{"workIds":["work-binding"]}', '[]', ?)`).run(now);
      connection.prepare(`INSERT INTO work_items
        (work_id, avatar_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-binding', 'workbench-binding', NULL, 'work', '{}', 'READ', 'COMPLETED', ?, ?)`).run(now, now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT input_id FROM work_items WHERE work_id = 'work-binding'",
      ).get())).toEqual({ input_id: "input-binding" });
      expect(() => upgraded.transaction((connection) => connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-unbound', 'workbench-binding', NULL, 'invalid', '{}', 'READ', 'PLANNED', ?, ?)`)
        .run(now, now))).toThrow();
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("terminalizes schema 038 UNKNOWN Work and makes its result eligible for goal synthesis again", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-unknown-work-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 38);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-07T06:54:20.327Z";
    const partner = await new PartnerRegistryService({
      clock: new TestClock(now), ids: new TestIds(), repository: new SqlitePartnerRegistryRepository(oldDatabase),
    }).add({ capabilities: [], displayName: "超时搭档", kind: "local-pi", skills: [], tools: [] });
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO workbenches
        (workbench_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
         memory_namespace_id, status, created_at, updated_at)
        VALUES ('workbench-unknown', '排查台', 'persona-unknown', 'summary', 'scope', 'project',
                'memory-unknown', 'ACTIVE', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, workbench_id, created_at, updated_at)
        VALUES ('goal-unknown', 'key-unknown', 'private goal', 'CONSUMED', 'workbench-unknown', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
        VALUES ('turn-unknown', 'goal-unknown', 'workbench-unknown', 'session-unknown', 'COMPLETED', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO dispatch_plans
        (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
        VALUES ('plan-unknown', 'turn-unknown', '{"workIds":["work-unknown"]}', '[]', ?)`).run(now);
      connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-unknown', 'workbench-unknown', 'goal-unknown', 'timeout work', '{}', 'READ', 'WAITING', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO dispatch_attempts
        (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id, status, created_at, updated_at)
        VALUES ('attempt-unknown', 'plan-unknown', 'work-unknown', ?, 1, 'action-unknown', 'UNKNOWN', ?, ?)`)
        .run(partner.partnerRevisionId, now, now);
      connection.prepare(`INSERT INTO partner_runs
        (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind,
         external_run_id, status, created_at, updated_at)
        VALUES ('run-unknown', 'attempt-unknown', 'action-unknown', 'workbench-unknown', 'work-unknown', ?,
                'LOCAL_PI', 'local:unknown', 'UNKNOWN', ?, ?)`).run(partner.partnerRevisionId, now, now);
      connection.prepare("INSERT INTO work_result_bodies (body_ref, body, created_at) VALUES ('body-unknown', 'private', ?)").run(now);
      connection.prepare(`INSERT INTO work_results
        (result_id, run_id, action_id, workbench_id, work_id, partner_revision_id, status, summary, body_ref,
         artifacts_json, is_late, is_authoritative, created_at)
        VALUES ('result-unknown', 'run-unknown', 'action-unknown', 'workbench-unknown', 'work-unknown', ?,
                'UNKNOWN', '', 'body-unknown', '[]', 0, 1, ?)`).run(partner.partnerRevisionId, now);
      connection.prepare("INSERT INTO work_result_verifications (result_id, status, created_at) VALUES ('result-unknown', 'NOT_REQUIRED', ?)").run(now);
      connection.prepare(`INSERT INTO partner_result_events
        (event_id, run_id, workbench_id, work_id, partner_revision_id, status, created_at)
        VALUES ('event-unknown', 'run-unknown', 'workbench-unknown', 'work-unknown', ?, 'UNKNOWN', ?)`)
        .run(partner.partnerRevisionId, now);
      connection.prepare(`INSERT INTO joi_goal_result_sets
        (original_input_id, revision, synthesized_revision, updated_at)
        VALUES ('goal-unknown', 1, 0, ?)`).run(now);
      connection.prepare(`INSERT INTO joi_goal_result_members
        (original_input_id, event_id, revision) VALUES ('goal-unknown', 'event-unknown', 1)`).run();
      connection.prepare(`UPDATE workbench_task_projections
        SET active_work_json = '[{"workId":"work-unknown","title":"timeout work","status":"WAITING"}]'
        WHERE workbench_id = 'workbench-unknown'`).run();
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      const facts = upgraded.transaction((connection) => ({
        memberCount: (connection.prepare(`SELECT COUNT(*) AS count FROM joi_goal_result_members
          WHERE event_id = 'event-unknown'`).get() as { count: number }).count,
        projection: connection.prepare(`SELECT active_work_json FROM workbench_task_projections
          WHERE workbench_id = 'workbench-unknown'`).get() as { active_work_json: string },
        work: connection.prepare("SELECT status FROM work_items WHERE work_id = 'work-unknown'").get(),
      }));
      expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      expect(facts.work).toEqual({ status: "FAILED" });
      expect(JSON.parse(facts.projection.active_work_json)).toEqual([]);
      expect(facts.memberCount).toBe(0);

      const [result] = await new SqliteWorkbenchAgentScan(upgraded).listUnsynthesizedResults("workbench-unknown");
      expect(result).toMatchObject({ eventId: "event-unknown", status: "UNKNOWN", workId: "work-unknown" });
      await expect(new SqliteJoiInboxRepository(upgraded).enqueuePartnerResult(result ?? {
        workbenchId: "missing", eventId: "missing", resultId: "missing", status: "UNKNOWN", summary: "", workId: "missing",
      })).resolves.toBe("joi_result_input:goal:goal-unknown");
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("creates the new orchestration schema on an empty database", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-schema-empty-"));
    const database = await openRuntimeDatabase({
      databasePath: path.join(root, "runtime.sqlite"),
      migrationsDirectory: path.resolve("resources/migrations"),
    });
    try {
      expect(database.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(joi_goal_outcomes)").all()))
        .toEqual(expect.arrayContaining([expect.objectContaining({ name: "disposition", notnull: 1 })]));
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(joi_harness_maps)").all()))
        .toEqual(expect.arrayContaining([expect.objectContaining({ name: "continuation_allowance", notnull: 1 })]));
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(joi_user_action_requests)").all()))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ name: "result_revision", notnull: 0 }),
          expect.objectContaining({ name: "work_id", notnull: 0 }),
          expect.objectContaining({ name: "run_id", notnull: 0 }),
        ]));
      expect(database.transaction((connection) => connection.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('workbench_agent_sessions', 'workbench_agent_conversation_entries') ORDER BY name",
      ).all())).toEqual([
        { name: "workbench_agent_conversation_entries" },
        { name: "workbench_agent_sessions" },
      ]);
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(model_source_revisions)").all()))
        .toEqual(expect.arrayContaining([expect.objectContaining({ name: "access_mode" }), expect.objectContaining({ name: "protocol" })]));
      // Nullable by design: NULL is the "not configured" state these four start in, so every
      // row written before the migration keeps resolving through the provider preset.
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(model_source_model_revisions)").all()))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ name: "compaction_threshold_percent", notnull: 0 }),
          expect.objectContaining({ name: "context_window", notnull: 0 }),
          expect.objectContaining({ name: "max_output_tokens", notnull: 0 }),
          expect.objectContaining({ name: "thinking_effort", notnull: 0 }),
        ]));
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(model_source_health)").all()))
        .toEqual(expect.arrayContaining([expect.objectContaining({ name: "last_error" })]));
      expect(database.transaction((connection) => connection.prepare("PRAGMA table_info(joi_inbox_messages)").all()))
        .toEqual(expect.arrayContaining([expect.objectContaining({ name: "clarification_prompt" }), expect.objectContaining({ name: "dismissed_at" })]));
      const names = database.transaction((connection) => connection.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      ).all().map((row) => String((row as { name: unknown }).name)));
      expect(names).toEqual(expect.arrayContaining([
        "workbenches",
        "workbench_change_requests",
        "workbench_merges",
        "model_sources",
        "model_source_credentials",
        "model_source_revisions",
        "model_source_model_revisions",
        "model_source_health",
        "partners",
        "partner_revisions",
        "partner_prompts",
        "partner_runs",
        "partner_result_events",
        "workbench_partner_policies",
        "joi_inbox_messages",
        "joi_attachments",
        "joi_inbox_attachments",
        "joi_turns",
        "joi_reasoning_projections",
        "work_items",
        "work_dependencies",
        "dispatch_attempts",
        "workspace_leases",
        "workbench_workspace_bindings",
        "workbench_workspace_roots",
        "workbench_task_projections",
        "workbench_context_snapshots",
        "work_results",
        "work_result_bodies",
        "joi_harness_maps",
        "joi_harness_paths",
        "joi_harness_decisions",
        "joi_harness_fog",
      ]));
    } finally {
      database.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("upgrades schema 050 outcomes, maps and Work-bound actions without losing their identity", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-goal-continuation-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 50);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-09-04T10:00:00.000Z";
    const clock = new TestClock(now);
    const ids = new TestIds();
    const workbench = await new WorkbenchRegistryService({ clock, ids, repository: new LegacyLifeStoreAdapter(oldDatabase) })
      .create({ name: "升级验证", personaSummary: "private", projectLabel: "joi", scopeSummary: "续跑" });
    const partner = await new PartnerRegistryService({ clock, ids, repository: new SqlitePartnerRegistryRepository(oldDatabase) })
      .add({ capabilities: [], displayName: "验证搭档", kind: "local-pi", skills: [], tools: [] });
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, clarification_reason_code, workbench_id, created_at, updated_at)
        VALUES ('goal-continuation-upgrade', 'key-continuation-upgrade', 'private goal', 'CLARIFICATION_REQUIRED',
                'question_required', ?, ?, ?)`).run(workbench.workbenchId, now, now);
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, workbench_id, session_id, status, created_at, updated_at)
        VALUES ('turn-continuation-upgrade', 'goal-continuation-upgrade', ?, 'session-continuation-upgrade',
                'COMPLETED', ?, ?)`).run(workbench.workbenchId, now, now);
      connection.prepare(`INSERT INTO dispatch_plans
        (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
        VALUES ('plan-continuation-upgrade', 'turn-continuation-upgrade', '{}', '[]', ?)`).run(now);
      connection.prepare(`INSERT INTO work_items
        (work_id, workbench_id, input_id, title, intent_json, access_mode, status, created_at, updated_at)
        VALUES ('work-continuation-upgrade', ?, 'goal-continuation-upgrade', '等待回答', '{}', 'READ', 'WAITING', ?, ?)`)
        .run(workbench.workbenchId, now, now);
      connection.prepare(`INSERT INTO dispatch_attempts
        (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id,
         status, created_at, updated_at)
        VALUES ('attempt-continuation-upgrade', 'plan-continuation-upgrade', 'work-continuation-upgrade', ?, 1,
                'dispatch-continuation-upgrade', 'WAITING_INPUT', ?, ?)`).run(partner.partnerRevisionId, now, now);
      connection.prepare(`INSERT INTO partner_runs
        (run_id, dispatch_attempt_id, action_id, workbench_id, work_id, partner_revision_id, kind,
         external_run_id, status, created_at, updated_at)
        VALUES ('run-continuation-upgrade', 'attempt-continuation-upgrade', 'dispatch-continuation-upgrade', ?,
                'work-continuation-upgrade', ?, 'LOCAL_PI', 'local:continuation-upgrade', 'WAITING_INPUT', ?, ?)`)
        .run(workbench.workbenchId, partner.partnerRevisionId, now, now);
      connection.prepare(`INSERT INTO joi_user_action_requests
        (action_id, input_id, work_id, run_id, kind, status, reason_code, prompt, created_at, updated_at)
        VALUES ('action-continuation-upgrade', 'goal-continuation-upgrade', 'work-continuation-upgrade',
                'run-continuation-upgrade', 'PARTNER_QUESTION', 'OPEN', 'question_required', '选择配置', ?, ?)`)
        .run(now, now);
      connection.prepare(`INSERT INTO joi_harness_maps
        (goal_input_id, workbench_id, destination, status, created_at, updated_at)
        VALUES ('goal-continuation-upgrade', ?, '完成验证', 'ACTIVE', ?, ?)`).run(workbench.workbenchId, now, now);
      connection.prepare(`INSERT INTO joi_goal_result_sets
        (original_input_id, revision, synthesized_revision, updated_at)
        VALUES ('goal-continuation-upgrade', 1, 1, ?)`).run(now);
      connection.prepare(`INSERT INTO joi_goal_outcomes
        (input_id, result_revision, completion_summary, completed_at, updated_at, disposition)
        VALUES ('goal-continuation-upgrade', 1, '保留的历史结论', ?, ?, 'COMPLETED')`).run(now, now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      expect(upgraded.transaction((connection) => ({
        action: connection.prepare(`SELECT action_id, work_id, run_id, result_revision, kind, status
          FROM joi_user_action_requests WHERE action_id = 'action-continuation-upgrade'`).get(),
        map: connection.prepare(`SELECT continuation_allowance FROM joi_harness_maps
          WHERE goal_input_id = 'goal-continuation-upgrade'`).get(),
        outcome: connection.prepare(`SELECT result_revision, disposition, completion_summary FROM joi_goal_outcomes
          WHERE input_id = 'goal-continuation-upgrade'`).get(),
      }))).toEqual({
        action: {
          action_id: "action-continuation-upgrade", kind: "PARTNER_QUESTION", result_revision: null,
          run_id: "run-continuation-upgrade", status: "OPEN", work_id: "work-continuation-upgrade",
        },
        map: { continuation_allowance: 2 },
        outcome: { completion_summary: "保留的历史结论", disposition: "COMPLETED", result_revision: 1 },
      });
      expect(() => upgraded.transaction((connection) => connection.prepare(`UPDATE joi_user_action_requests
        SET decision = 'CONTINUE' WHERE action_id = 'action-continuation-upgrade'`).run())).toThrow();
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("backfills legacy identities without changing old counts and maps the primary Agent to preferred Partner", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-schema-upgrade-"));
    const legacyMigrations = path.join(root, "legacy-migrations");
    await copyMigrationsThrough(legacyMigrations, 16);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: legacyMigrations });
    const clock = new TestClock();
    const ids = new TestIds();
    const sse = { publish: () => undefined };
    const agents = new AgentService({ clock, ids, store: oldDatabase.store });
    const lives = new LifeService({ clock, ids, publisher: sse, store: oldDatabase.store });
    const agent = await agents.createShell({ cardUrl: "http://192.168.1.20/card.json", name: "旧主 Agent" });
    await agents.activateForReadiness(agent.agentConnectionId);
    const legacy = await lives.create({
      mainAgentConnectionId: agent.agentConnectionId,
      name: "产品工作",
      personaSummary: "保留全部旧上下文",
      timezone: "Asia/Shanghai",
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.inspect().schemaVersion).toBe(await expectedSchemaVersion());
      const counts = upgraded.transaction((connection) => ({
        agents: (connection.prepare("SELECT COUNT(*) AS count FROM agent_connections").get() as { count: number }).count,
        workbenches: (connection.prepare("SELECT COUNT(*) AS count FROM workbenches").get() as { count: number }).count,
        lives: (connection.prepare("SELECT COUNT(*) AS count FROM lives").get() as { count: number }).count,
        partners: (connection.prepare("SELECT COUNT(*) AS count FROM partners").get() as { count: number }).count,
      }));
      expect(counts).toEqual({ agents: 1, workbenches: 1, lives: 1, partners: 1 });

      const mapping = upgraded.transaction((connection) => connection.prepare(`
        SELECT a.workbench_id, a.legacy_life_id, p.preferred_partner_id
          FROM workbenches a JOIN workbench_partner_policies p ON p.workbench_id = a.workbench_id
         WHERE a.workbench_id = ?`).get(legacy.lifeId)) as { workbench_id: string; legacy_life_id: string; preferred_partner_id: string };
      expect(mapping).toEqual({
        workbench_id: legacy.lifeId,
        legacy_life_id: legacy.lifeId,
        preferred_partner_id: `partner_${agent.agentConnectionId}`,
      });

      const adapter = new LegacyLifeStoreAdapter(upgraded);
      expect(await adapter.getWorkbench(legacy.lifeId)).toMatchObject({
        workbenchId: legacy.lifeId,
        profile: { name: "产品工作", personaSummary: "保留全部旧上下文" },
      });
      expect(await adapter.getPreferredPartnerId(legacy.lifeId)).toBe(`partner_${agent.agentConnectionId}`);

      const upgradedSse = { publish: () => undefined };
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
      ).all())).toEqual(expect.arrayContaining([{ name: "mirror_new_life_as_workbench" }]));
      const compatibilityLives = new LifeService({ clock, ids, publisher: upgradedSse, store: upgraded.store });
      const mirrored = await compatibilityLives.create({
        mainAgentConnectionId: agent.agentConnectionId,
        name: "兼容创建",
        personaSummary: "旧 API 仍会镜像 Workbench",
        timezone: "Asia/Shanghai",
      });
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT workbench_id, status FROM workbenches WHERE workbench_id = ?",
      ).get(mirrored.lifeId))).toEqual({ workbench_id: mirrored.lifeId, status: "ACTIVE" });
      expect(await adapter.getWorkbench(mirrored.lifeId)).toMatchObject({ profile: { name: "兼容创建" } });
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT kind, status FROM workbench_workspace_bindings WHERE workbench_id = ?",
      ).get(mirrored.lifeId))).toEqual({ kind: "MANAGED", status: "PROVISIONING" });

      const registry = new WorkbenchRegistryService({ clock, ids, repository: adapter });
      const nativeWorkbench = await registry.create({
        name: "原生 Workbench",
        personaSummary: "由唯一 joi 创建",
        projectLabel: "新工程",
        scopeSummary: "新的隔离范围",
      });
      expect(await adapter.getWorkbench(nativeWorkbench.workbenchId)).toMatchObject({
        profile: { name: "原生 Workbench", scopeSummary: "新的隔离范围" },
        project: { label: "新工程" },
      });
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT kind, status FROM workbench_workspace_bindings WHERE workbench_id = ?",
      ).get(nativeWorkbench.workbenchId))).toEqual({ kind: "MANAGED", status: "PROVISIONING" });
      const provisioningPayload = upgraded.transaction((connection) => connection.prepare(
        "SELECT payload_json FROM outbox WHERE outbox_id = ?",
      ).get(`workbench_workspace_provision:${nativeWorkbench.workbenchId}`)) as { payload_json: string };
      expect(provisioningPayload.payload_json).not.toContain(path.parse(databasePath).root);
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("backfills existing source protocols without changing credentials", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-schema-protocol-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 21);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-07-30T10:00:00.000Z";
    oldDatabase.transaction((connection) => {
      connection.prepare(`INSERT INTO model_source_credentials
        (provider_id, credential_type, encrypted_blob, credential_version, updated_at)
        VALUES ('joi-source:kimi-old', 'api_key', ?, 1, ?)`)
        .run(new Uint8Array([7, 8, 9]), now);
      connection.prepare(`INSERT INTO model_sources
        (source_id, status, active_source_revision_id, active_model_revision_id, created_at, updated_at)
        VALUES ('kimi-old', 'DRAFT', NULL, NULL, ?, ?)`)
        .run(now, now);
      connection.prepare(`INSERT INTO model_source_revisions
        (source_revision_id, source_id, kind, access_mode, display_name, credential_ref, credential_version, created_at)
        VALUES ('revision-kimi-old', 'kimi-old', 'kimi', 'coding-plan', 'Kimi Code', 'joi-source:kimi-old', 1, ?)`)
        .run(now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT protocol FROM model_source_revisions WHERE source_revision_id = 'revision-kimi-old'",
      ).get())).toEqual({ protocol: "anthropic" });
      expect(upgraded.transaction((connection) => connection.prepare(
        "SELECT length(encrypted_blob) AS size FROM model_source_credentials WHERE provider_id = 'joi-source:kimi-old'",
      ).get())).toEqual({ size: 3 });
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("invalidates pre-027 work and instances while provisioning every active Workbench", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "joi-schema-workbench-private-upgrade-"));
    const oldMigrations = path.join(root, "old-migrations");
    await copyMigrationsThrough(oldMigrations, 26);
    const databasePath = path.join(root, "runtime.sqlite");
    const oldDatabase = await openRuntimeDatabase({ databasePath, migrationsDirectory: oldMigrations });
    const now = "2026-08-01T10:00:00.000Z";
    const partners = new PartnerRegistryService({
      clock: new TestClock(now), ids: new TestIds(), repository: new SqlitePartnerRegistryRepository(oldDatabase),
    });
    const partner = await partners.add({ capabilities: [], displayName: "旧搭档", kind: "local-pi", skills: [], tools: [] });
    oldDatabase.transaction((connection) => {
      connection.prepare("UPDATE partner_revisions SET workspace_ref = 'C:\\\\legacy\\\\must-not-run' WHERE partner_revision_id = ?")
        .run(partner.partnerRevisionId);
      connection.prepare(`INSERT INTO avatars
        (avatar_id, name, persona_revision_id, persona_summary, scope_summary, project_label,
         memory_namespace_id, task_summary, status, created_at, updated_at)
        VALUES ('workbench-upgrade', '升级 Workbench', 'persona-upgrade', 'private persona', 'scope', 'project',
                'memory-upgrade', '', 'ACTIVE', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_inbox_messages
        (input_id, idempotency_key, body, status, avatar_id, created_at, updated_at)
        VALUES ('input-upgrade', 'idem-upgrade', 'private body', 'ROUTED', 'workbench-upgrade', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO joi_turns
        (turn_id, input_id, avatar_id, session_id, status, created_at, updated_at)
        VALUES ('turn-upgrade', 'input-upgrade', 'workbench-upgrade', 'session-upgrade', 'RUNNING', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO dispatch_plans
        (dispatch_plan_id, turn_id, candidate_json, policy_result_json, created_at)
        VALUES ('plan-upgrade', 'turn-upgrade', '{}', '{}', ?)`).run(now);
      connection.prepare(`INSERT INTO work_items
        (work_id, avatar_id, input_id, title, intent_json, access_mode, workspace_ref, status, created_at, updated_at)
        VALUES ('work-upgrade', 'workbench-upgrade', 'input-upgrade', 'old work', '{}', 'WRITE',
                'C:\\\\legacy\\\\must-not-run', 'RUNNING', ?, ?)`).run(now, now);
      connection.prepare(`INSERT INTO partner_instances
        (instance_id, partner_id, partner_revision_id, session_policy, status, engine, created_at, last_used_at)
        VALUES ('instance-upgrade', ?, ?, 'RESIDENT', 'BUSY', 'PI_CORE', ?, ?)`)
        .run(partner.partnerId, partner.partnerRevisionId, now, now);
      connection.prepare(`INSERT INTO dispatch_attempts
        (dispatch_attempt_id, dispatch_plan_id, work_id, partner_revision_id, registry_revision, action_id,
         status, instance_id, created_at, updated_at)
        VALUES ('attempt-upgrade', 'plan-upgrade', 'work-upgrade', ?, 1, 'action-upgrade',
                'RUNNING', 'instance-upgrade', ?, ?)`).run(partner.partnerRevisionId, now, now);
      connection.prepare(`INSERT INTO partner_runs
        (run_id, dispatch_attempt_id, action_id, avatar_id, work_id, partner_revision_id, kind,
         external_run_id, status, created_at, updated_at)
        VALUES ('run-upgrade', 'attempt-upgrade', 'action-upgrade', 'workbench-upgrade', 'work-upgrade', ?,
                'A2A', 'remote-upgrade', 'WAITING_INPUT', ?, ?)`).run(partner.partnerRevisionId, now, now);
    });
    oldDatabase.close();

    const upgraded = await openRuntimeDatabase({ databasePath, migrationsDirectory: path.resolve("resources/migrations") });
    try {
      const facts = upgraded.transaction((connection) => ({
        attempt: connection.prepare("SELECT status FROM dispatch_attempts WHERE dispatch_attempt_id = 'attempt-upgrade'").get(),
        binding: connection.prepare("SELECT kind, status FROM workbench_workspace_bindings WHERE workbench_id = 'workbench-upgrade'").get(),
        cancel: connection.prepare("SELECT kind, payload_json, status FROM outbox WHERE outbox_id = 'partner_cancel_027:run-upgrade'").get(),
        instance: connection.prepare("SELECT workbench_id, disposal_reason, status FROM partner_instances WHERE instance_id = 'instance-upgrade'").get(),
        work: connection.prepare("SELECT status FROM work_items WHERE work_id = 'work-upgrade'").get(),
      }));
      expect(facts).toEqual({
        attempt: { status: "FAILED" },
        binding: { kind: "MANAGED", status: "PROVISIONING" },
        cancel: { kind: "partner.cancel", payload_json: '{"runId":"run-upgrade","actionId":"action-upgrade"}', status: "PENDING" },
        instance: { workbench_id: null, disposal_reason: "upgrade_027", status: "DISPOSED" },
        work: { status: "CANCELED" },
      });
      expect(await new SqlitePartnerRegistryRepository(upgraded).getActive(partner.partnerId))
        .not.toHaveProperty("workspaceRef");
    } finally {
      upgraded.close();
      await rm(root, { force: true, recursive: true });
    }
  });
});
