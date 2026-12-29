import {
  base64Field,
  HttpError,
  MAX_ATTACHMENT_REQUEST_BYTES,
  optionalStringArray,
  readJson,
  sendJson,
  sendMessageJson,
  sessionToken,
  stringField,
} from "../http-core.js";
import { joiHomeFeedService, joiInboxService, modelSourceService } from "../api-dependencies.js";
import { exact, pattern, type RouteDefinition } from "../route-types.js";
import { modelSourceRuntime } from "../../../application/model-sources/model-source-health.js";
import { isProfileText } from "../../../application/joi/joi-attachment-context.js";

export const JOI_READ_ROUTES: RouteDefinition[] = [
  {
    auth:'read',id:'GET /api/v1/joi/goals/:goalId/interjections',match:pattern('GET',/^\/api\/v1\/joi\/goals\/([^/]+)\/interjections$/),
    handle:async(ctx,match)=>{
      const cursor=ctx.url.searchParams.get('cursor');
      const service=joiInboxService(ctx.dependencies);
      if(!service.listInterjections)throw new HttpError('goal_interjection_unavailable','Interjections are unavailable.',503);
      sendJson(ctx.response,200,await service.listInterjections(decodeURIComponent((match as RegExpExecArray)[1]??''),{limit:Number(ctx.url.searchParams.get('limit')??'20'),...(cursor===null?{}:{cursor})}));
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi",
    match: exact("GET", "/api/v1/joi"),
    handle: async (ctx) => {
      const sources = await modelSourceService(ctx.dependencies).list();
      sendJson(ctx.response, 200, {
        workbenchChanges: ctx.dependencies.workbenchChanges === undefined ? [] : await ctx.dependencies.workbenchChanges.listPending(),
        workbenches: ctx.dependencies.workbenches === undefined ? [] : await ctx.dependencies.workbenches.listSummaries(),
        modelSources: sources,
        partners: ctx.dependencies.partners === undefined ? [] : await ctx.dependencies.partners.list(),
        runtime: modelSourceRuntime(sources),
        work: ctx.dependencies.work === undefined ? [] : await ctx.dependencies.work.listActive(),
      });
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/runtime",
    match: exact("GET", "/api/v1/joi/runtime"),
    handle: async (ctx) => {
      sendJson(ctx.response, 200, modelSourceRuntime(await modelSourceService(ctx.dependencies).list()));
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/messages",
    match: exact("GET", "/api/v1/joi/messages"),
    handle: async (ctx) => {
      sendJson(ctx.response, 200, { items: await joiInboxService(ctx.dependencies).list() });
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/activity",
    match: exact("GET", "/api/v1/joi/activity"),
    handle: async (ctx) => {
      if (ctx.dependencies.joiActivity === undefined) throw new HttpError("joi_activity_unavailable", "joi activity is unavailable.", 503);
      sendJson(ctx.response, 200, { items: await ctx.dependencies.joiActivity.listActivity(100) });
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/turn-progress",
    match: exact("GET", "/api/v1/joi/turn-progress"),
    handle: async ctx => {
      const progress = ctx.dependencies.joiTurnProgress;
      if (!progress) throw new HttpError("joi_progress_unavailable", "Turn progress is unavailable.", 503);
      const after = ctx.url.searchParams.get("after");
      if (after !== null) {
        const started = performance.now();
        const controller = new AbortController();
        const cancel = () => controller.abort();
        const disconnected = () => ctx.response.destroyed;
        const timer = setTimeout(cancel, 6500);
        ctx.response.once("close", cancel);
        try {
          if (disconnected()) return;
          await progress.waitForChange(after, controller.signal);
        } finally {
          ctx.idleWaitMs = performance.now() - started;
          clearTimeout(timer);
          ctx.response.off("close", cancel);
        }
        if (disconnected()) return;
        await ctx.dependencies.auth.authenticate(sessionToken(ctx.request));
      }
      sendJson(ctx.response, 200, progress.snapshot());
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/home-feed",
    match: exact("GET", "/api/v1/joi/home-feed"),
    handle: async (ctx) => {
      const feed = await joiHomeFeedService(ctx.dependencies).load();
      sendMessageJson(ctx, 200, {
        ...feed,
        workbenchChanges: ctx.dependencies.workbenchChanges === undefined ? [] : await ctx.dependencies.workbenchChanges.listPending(),
      });
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/goals/:goalId/detail",
    match: pattern("GET", /^\/api\/v1\/joi\/goals\/([^/]+)\/detail$/),
    handle: async (ctx, match) => {
      const service = joiHomeFeedService(ctx.dependencies);
      if (service.loadGoalDetail === undefined) throw new HttpError("joi_home_feed_unavailable", "Goal detail is unavailable.", 503);
      const view = ctx.url.searchParams.get("view");
      if (view !== null && view !== "summary" && view !== "map") throw new HttpError("goal_detail_page_invalid", "Goal detail view is invalid.", 400);
      const result = await service.loadGoalDetail(decodeURIComponent((match as RegExpExecArray)[1] ?? ""), {
        offset: Number(ctx.url.searchParams.get("offset") ?? "0"),
        limit: Number(ctx.url.searchParams.get("limit") ?? "50"),
        ...(view === null ? {} : { view }),
      });
      if (result === null) throw new HttpError("goal_not_found", "Goal was not found.", 404);
      sendJson(ctx.response, 200, result);
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/goals/:goalId/turns",
    match: pattern("GET", /^\/api\/v1\/joi\/goals\/([^/]+)\/turns$/),
    handle: async (ctx, match) => {
      const service = joiHomeFeedService(ctx.dependencies);
      if (service.listGoalTurns === undefined) throw new HttpError("joi_home_feed_unavailable", "JOI turn history is unavailable.", 503);
      const cursor = ctx.url.searchParams.get("cursor");
      const result = await service.listGoalTurns(decodeURIComponent((match as RegExpExecArray)[1] ?? ""), {
        limit: Number(ctx.url.searchParams.get("limit") ?? "24"), ...(cursor === null ? {} : { cursor }),
      });
      if (result === null) throw new HttpError("goal_not_found", "Goal was not found.", 404);
      sendJson(ctx.response, 200, result);
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/goals/:goalId/results",
    match: pattern("GET", /^\/api\/v1\/joi\/goals\/([^/]+)\/results$/),
    handle: async (ctx, match) => {
      const service = joiHomeFeedService(ctx.dependencies);
      if (service.listGoalResults === undefined) throw new HttpError("joi_home_feed_unavailable", "Result history is unavailable.", 503);
      const cursor = ctx.url.searchParams.get("cursor");
      const result = await service.listGoalResults(decodeURIComponent((match as RegExpExecArray)[1] ?? ""), {
        limit: Number(ctx.url.searchParams.get("limit") ?? "20"), ...(cursor === null ? {} : { cursor }),
      });
      if (result === null) throw new HttpError("goal_not_found", "Goal was not found.", 404);
      sendJson(ctx.response, 200, result);
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/goals/:goalId/artifacts",
    match: pattern("GET", /^\/api\/v1\/joi\/goals\/([^/]+)\/artifacts$/),
    handle: async (ctx, match) => {
      const service = joiHomeFeedService(ctx.dependencies);
      if (service.listGoalArtifacts === undefined) throw new HttpError("joi_home_feed_unavailable", "Goal artifacts are unavailable.", 503);
      const cursor = ctx.url.searchParams.get("cursor");
      const resultId=ctx.url.searchParams.get("resultId");
      const page = await service.listGoalArtifacts(decodeURIComponent((match as RegExpExecArray)[1] ?? ""), {
        limit: Number(ctx.url.searchParams.get("limit") ?? "20"), ...(cursor === null ? {} : { cursor }),
        ...(resultId === null ? {} : { resultId }),
      });
      if (page === null) throw new HttpError("goal_not_found", "Goal was not found.", 404);
      sendJson(ctx.response, 200, page);
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/joi/goals/:goalId/results/:resultId",
    match: pattern("GET", /^\/api\/v1\/joi\/goals\/([^/]+)\/results\/([^/]+)$/),
    handle: async (ctx, match) => {
      const service = joiHomeFeedService(ctx.dependencies);
      if (service.getGoalResult === undefined) throw new HttpError("joi_home_feed_unavailable", "Result history is unavailable.", 503);
      const parts = match as RegExpExecArray;
      const result = await service.getGoalResult(decodeURIComponent(parts[1] ?? ""), decodeURIComponent(parts[2] ?? ""));
      if (result === null) throw new HttpError("goal_result_not_found", "Result was not found.", 404);
      sendMessageJson(ctx, 200, result);
    },
  },
  {
    auth: "read",
    id: "GET /api/v1/work",
    match: exact("GET", "/api/v1/work"),
    handle: async (ctx) => {
      sendJson(ctx.response, 200, { items: ctx.dependencies.work === undefined ? [] : await ctx.dependencies.work.listActive() });
    },
  },
];

export const JOI_WRITE_ROUTES: RouteDefinition[] = [
  {
    auth:'write',id:'POST /api/v1/joi/goals/:goalId/interjections',match:pattern('POST',/^\/api\/v1\/joi\/goals\/([^/]+)\/interjections$/),
    handle:async(ctx,match)=>{
      const key=ctx.request.headers['idempotency-key'];
      if(typeof key!=='string')throw new HttpError('idempotency_key_required','Idempotency-Key is required.',400);
      const body=await readJson(ctx.request);
      const service=joiInboxService(ctx.dependencies);
      if(!service.interject)throw new HttpError('goal_interjection_unavailable','Interjections are unavailable.',503);
      const target = body.partnerId === undefined ? undefined : {
        partnerId: stringField(body, "partnerId"),
        ...(body.workId !== undefined ? { workId: stringField(body, "workId") } : {}),
        ...(body.runId !== undefined ? { runId: stringField(body, "runId") } : {}),
      };
      sendJson(ctx.response,202,await service.interject({goalInputId:decodeURIComponent((match as RegExpExecArray)[1]??''),idempotencyKey:key,text:stringField(body,'text'),
        ...(body.attachmentIds!==undefined?{attachmentIds:optionalStringArray(body,"attachmentIds")??[]}:{}),
        ...(body.whenPaused===true?{whenPaused:true}:{}), ...(target ? { target } : {})}));
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/goals/:goalId/history/:sequence/execution",
    match: pattern("POST", /^\/api\/v1\/joi\/goals\/([^/]+)\/history\/(\d+)\/execution$/),
    handle: async (ctx, match) => {
      const service = joiInboxService(ctx.dependencies);
      if (!service.moveReplyToExecution) throw new HttpError("goal_history_unavailable", "History corrections are unavailable.", 503);
      const parts = match as RegExpExecArray;
      await service.moveReplyToExecution(decodeURIComponent(parts[1] ?? ""), Number(parts[2]));
      sendJson(ctx.response, 200, { placement: "EXECUTION" });
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages",
    match: exact("POST", "/api/v1/joi/messages"),
    handle: async (ctx) => {
      const idempotencyKey = ctx.request.headers["idempotency-key"];
      if (typeof idempotencyKey !== "string") throw new HttpError("idempotency_key_required", "Idempotency-Key is required.", 400);
      const body = await readJson(ctx.request);
      const accepted = await joiInboxService(ctx.dependencies).accept({
        attachmentIds: optionalStringArray(body, "attachmentIds") ?? [],
        ...(typeof body.workbenchId === "string" ? { workbenchId: body.workbenchId } : {}),
        idempotencyKey,
        text: stringField(body, "text"),
      });
      sendJson(ctx.response, 202, accepted);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/clarify",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/clarify$/),
    handle: async (ctx, match) => {
      const body = await readJson(ctx.request);
      const clarified = await joiInboxService(ctx.dependencies).clarify({
        ...(typeof body.actionChoice === "string" ? { actionChoice: body.actionChoice } : {}),
        ...(typeof body.partnerId === "string" ? { partnerId: body.partnerId } : {}),
        ...(typeof body.questionId === "string" ? { questionId: body.questionId } : {}),
        ...(typeof body.questionVersion === "number" ? { questionVersion: body.questionVersion } : {}),
        ...(typeof body.workbenchId === "string" ? { workbenchId: body.workbenchId } : {}),
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
        ...(typeof body.text === "string" ? { text: body.text } : {}),
      });
      sendJson(ctx.response, 202, clarified);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/cancel",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/cancel$/),
    handle: async (ctx, match) => {
      const canceled = await joiInboxService(ctx.dependencies).cancel({
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
      });
      sendJson(ctx.response, 200, canceled);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/dismiss",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/dismiss$/),
    handle: async (ctx, match) => {
      const dismissed = await joiInboxService(ctx.dependencies).dismiss({
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
      });
      sendJson(ctx.response, 200, dismissed);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/archive",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/archive$/),
    handle: async (ctx, match) => {
      const archived = await joiInboxService(ctx.dependencies).archive({
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
      });
      sendJson(ctx.response, 200, archived);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/unarchive",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/unarchive$/),
    handle: async (ctx, match) => {
      const unarchived = await joiInboxService(ctx.dependencies).unarchive({
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
      });
      sendJson(ctx.response, 200, unarchived);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/close-historical-review",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/close-historical-review$/),
    handle: async (ctx, match) => {
      const closed = await joiInboxService(ctx.dependencies).closeHistoricalReview({
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
      });
      sendJson(ctx.response, 200, closed);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/messages/:inputId/retry",
    match: pattern("POST", /^\/api\/v1\/joi\/messages\/([^/]+)\/retry$/),
    handle: async (ctx, match) => {
      const body = await readJson(ctx.request);
      const retried = await joiInboxService(ctx.dependencies).retry({
        ...(body.attachmentIds!==undefined?{attachmentIds:optionalStringArray(body,"attachmentIds")??[]}:{}),
        ...(typeof body.requestId === "string" ? {requestId:body.requestId}:{}),
        ...(typeof body.partnerId === "string" ? {partnerId:body.partnerId}:{}),
        inputId: decodeURIComponent((match as RegExpExecArray)[1] ?? ""),
        ...(typeof body.text === "string" ? { text: body.text } : {}),
      });
      sendJson(ctx.response, 202, retried);
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/attachments",
    match: exact("POST", "/api/v1/joi/attachments"),
    handle: async (ctx) => {
      if (ctx.dependencies.joiAttachments === undefined) throw new HttpError("joi_attachment_service_unavailable", "joi attachment storage is unavailable.", 503);
      const body = await readJson(ctx.request, MAX_ATTACHMENT_REQUEST_BYTES);
      const file = {
        bytes: base64Field(body, "bytes"),
        filename: stringField(body, "filename"),
        mimeType: stringField(body, "mimeType"),
      };
      if (body.purpose === "profile" && !isProfileText(file))
        throw new HttpError("group_attachment_invalid", "Choose a UTF-8 text file.", 400);
      sendJson(ctx.response, 201, await ctx.dependencies.joiAttachments.upload({
        ...file, ...(body.purpose === "mail" ? { purpose: "mail" } : {}),
      }));
    },
  },
  {
    auth: "write",
    id: "POST /api/v1/joi/attachments/import",
    match: exact("POST", "/api/v1/joi/attachments/import"),
    handle: async (ctx) => {
      if (ctx.dependencies.joiAttachments === undefined) throw new HttpError("joi_attachment_service_unavailable", "joi attachment storage is unavailable.", 503);
      const body = await readJson(ctx.request, MAX_ATTACHMENT_REQUEST_BYTES);
      sendJson(ctx.response, 201, await ctx.dependencies.joiAttachments.importPath({ path: stringField(body, "path") }));
    },
  },
];
