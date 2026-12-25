import { JOI_MAILBOX, MAIL_CHECK_MS, type MailCommand, type MailReason } from "../../../shared/mailbox.js";
import { DomainError } from "../../domain/errors.js";
import type { Clock, IdGenerator } from "../ports/runtime-store.js";
import type { IncomingRequest, MailBatch, MailDecision, MailPlanner, MailStore } from "../ports/mailbox.js";
import type { JoiAttachmentPort } from "../ports/managed-file-ports.js";
import { buildJoiAttachmentContext } from "./joi-attachment-context.js";
import type { JoiInboxService } from "./joi-inbox-service.js";

function sameAudience(first: IncomingRequest, other: IncomingRequest) {
  return (
    first.from === other.from && first.owner === other.owner && first.host === other.host && first.origin === other.origin
  );
}

export class MailboxService {
  readonly #checking = new Map<string, AbortController>();
  readonly #missedInternalChecks = new Set<string>();
  readonly #dispatching = new Set<string>();
  readonly #delivering = new Map<string, AbortController>();
  #stopped = false;

  constructor(
    private readonly deps: {
      store: MailStore;
      inbox: Pick<JoiInboxService, "accept">;
      planner: MailPlanner;
      attachments?: Pick<JoiAttachmentPort, "read">;
      clock: Clock;
      ids: IdGenerator;
    },
  ) {}

  #now() {
    return this.deps.clock.now().toISOString();
  }
  read(owner: string) {
    return this.deps.store.read(owner);
  }

  attachment(id: string, index: number) {
    return this.deps.store.files(id)[index]?.attachmentId;
  }

  write(command: MailCommand) {
    if (command.action === "send" && (!command.body.trim() || !command.subject.trim() || command.from === command.to))
      throw new DomainError("mail_invalid", "Choose another recipient and include a subject and message.");
    this.deps.store.write(command, this.#now());
  }

  stop() {
    this.#stopped = true;
    for (const check of this.#checking.values()) check.abort();
    for (const delivery of this.#delivering.values()) delivery.abort();
  }

  /** The runtime owns the clock. One slow model must not block other owners, replies or expiry. */
  async tick() {
    if (this.#stopped) return;
    const { store } = this.deps;
    const now = this.#now();
    store.expire(now);
    const due = new Set(store.due(now));
    const missed = [...this.#missedInternalChecks].filter(
      (owner) => !due.has(owner) && !this.#checking.has("owner:" + owner),
    );
    await Promise.all([
      this.#flush(),
      ...[...due].map((owner) => this.#check(owner, now)),
      ...missed.map((owner) => this.#check(owner, now, true)),
    ]);
  }

  async #check(owner: string, now: string, catchUp = false) {
    const { store } = this.deps;
    const batch = store.check(owner, now, catchUp);
    this.#missedInternalChecks.delete(owner);
    if (!batch?.requests.length) return;
    const internal = batch.requests.filter((r) => !r.external);
    const batches: MailBatch[] = batch.requests
      .filter((r) => r.external)
      .map((request) => ({
        owner,
        requests: [request],
        active: [],
        ...(batch.groups ? { groups: batch.groups } : {}),
      }));
    if (internal.length) batches.push({ ...batch, requests: internal });
    await Promise.all(
      batches.map(async (part) => {
        // Only internal letters may be merged. A long-running external check owns just its receipt.
        const token = part.requests[0]?.external ? "receipt:" + part.requests[0].id : "owner:" + owner;
        if (this.#checking.has(token)) {
          if (!part.requests[0]?.external) this.#missedInternalChecks.add(owner);
          return;
        }
        const controller = new AbortController();
        this.#checking.set(token, controller);
        let jobs: string[] = [];
        try {
          const input = part.owner === JOI_MAILBOX && part.requests.some(request => request.files.length)
            ? await this.#withMaterials(part) : part;
          controller.signal.throwIfAborted();
          const decisions = await this.deps.planner.plan(input, controller.signal);
          if (!this.#stopped) jobs = this.#schedule(part, decisions);
        } catch (error) {
          if (this.#stopped) return;
          const reason: MailReason =
            error instanceof DomainError && error.code === "model_source_not_ready" ? "model" : "planning";
          store.defer(
            part.requests.map((item) => item.id),
            reason,
          );
        } finally {
          this.#checking.delete(token);
        }
        if (!this.#stopped && jobs.length) await this.#flush(jobs);
      }),
    );
  }

  // Joi may answer directly. A group planner needs only the names until its task receives the originals.
  async #withMaterials(batch: MailBatch): Promise<MailBatch> {
    const { attachments, store } = this.deps;
    if (!attachments) return batch;
    const ids = new Map<string, string>();
    const files = batch.requests.flatMap((request, letterIndex) => !request.files.length ? [] :
      store.files(request.id).map((file, fileIndex) => {
        const alias = `letter-${String(letterIndex + 1)}-file-${String(fileIndex + 1)}`;
        ids.set(alias, file.attachmentId);
        return { ...file, attachmentId: alias };
      }));
    if (!files.length) return batch;
    const { images, promptAddendum } = await buildJoiAttachmentContext({
      attachments: files,
      reader: alias => attachments.read(ids.get(alias) ?? ""),
    });
    return { ...batch, attachments: { images, promptAddendum } };
  }

  #schedule(batch: MailBatch, decisions: MailDecision[]) {
    const { store, ids } = this.deps;
    const jobs: string[] = [];
    const pending = new Map(batch.requests.map((item) => [item.id, item]));
    for (const decision of decisions) {
      const first = pending.get(decision.ids[0] ?? "");
      if (
        !first ||
        new Set(decision.ids).size !== decision.ids.length ||
        !decision.ids.every((id) => {
          const request = pending.get(id);
          return request && sameAudience(first, request);
        })
      )
        continue;
      if ("defer" in decision) store.defer(decision.ids, decision.defer);
      else if ("reply" in decision) {
        if (first.owner !== JOI_MAILBOX || decision.ids.length !== 1 || !decision.reply.trim()) continue;
        store.answer(first.id, decision.reply.trim(), this.#now());
      } else {
        const host = first.owner === JOI_MAILBOX ? batch.groups?.find((g) => g.id === decision.host)?.id : first.host;
        if (!host || (decision.host && decision.host !== host)) continue;
        const jobId = ids.next("mailjob");
        jobs.push(jobId);
        store.schedule({ ids: decision.ids, host, jobId, title: decision.title.trim() || first.subject }, this.#now());
      }
      for (const id of decision.ids) pending.delete(id);
    }
    if (pending.size) store.defer([...pending.keys()], "planning");
    return jobs;
  }

  async #flush(jobs?: string[]) {
    const { store, inbox, clock } = this.deps;
    const next = () => new Date(clock.now().getTime() + MAIL_CHECK_MS).toISOString();
    const { dispatch, deliver } = store.outbox(this.#now(), jobs);
    const replies = deliver.map(async (id) => {
      if (this.#delivering.has(id)) return;
      const controller = new AbortController();
      this.#delivering.set(id, controller);
      try {
        const input = store.composition(id);
        const summary = input ? await this.deps.planner.compose?.(input, controller.signal) : undefined;
        if (input && !summary?.trim()) throw new DomainError("mail_summary_missing", "No public reply available.");
        if (!this.#stopped) store.deliver(id, this.#now(), summary);
      } catch {
        if (!this.#stopped) store.fail(id, "delivery", next());
      } finally {
        this.#delivering.delete(id);
      }
    });
    await Promise.all([
      ...replies,
      ...dispatch.map(async ({ id, host, text, title, attachmentIds }) => {
        if (this.#dispatching.has(id)) return;
        this.#dispatching.add(id);
        const requestId = "mail:" + id;
        try {
          await inbox.accept({
            idempotencyKey: requestId,
            workbenchId: host,
            text,
            attachmentIds,
            dispatch: {
              mailJobId: id,
              command: { intent: "TASK", requestId, workbenchId: host, fromGroup: host, text, attachmentIds },
              message: { requestId, workbenchId: host, fromGroup: host, input: title, title, createdAt: this.#now() },
            },
          });
        } catch {
          if (!this.#stopped) store.fail(id, "dispatch", next());
        } finally {
          this.#dispatching.delete(id);
        }
      }),
    ]);
  }
}
