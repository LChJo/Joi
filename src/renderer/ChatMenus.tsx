import {
  ArchiveIcon,
  ChartBarIcon,
  DevicesIcon,
  CheckIcon,
  ClockClockwiseIcon,
  FolderOpenIcon,
  GearSixIcon,
  EnvelopeSimpleIcon,
  EyeSlashIcon,
  PencilSimpleIcon,
  PlugIcon,
  PlusIcon,
  SignOutIcon,
  TrashIcon,
  UsersThreeIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatGroup, GroupProfileChange } from "../shared/desktop-chat";
import { GroupProfileEditor } from "./GroupProfile";
import { starterScenes } from "../shared/starter-scenes";
import { Badge, Blank, Face, GroupFace, JoiArt, Row, Team } from "./ChatIdentity";
import { t } from "./i18n";
import { manageChatTarget, useDesk, useEditorDraft, type Modal, type PendingTarget } from "./useDesktopChat";
import { groupMembers, taskList, type DeskTask } from "./desktop-tasks";
import { addressedBody, mention, routeAnswer, tryScene, createForChoice, questionKey } from "./useChatSend";
import { useMailAction } from "./useMailbox";
import { ArchivePreview } from "./ArchivePreview";
import { CONVERSATION_TITLE_MAX_LENGTH, type ConversationSummaryDto } from "../shared/conversations";

export function ChatMenu({ menu }: { menu: PendingTarget }) {
  const desk = useDesk();
  const { setMenu, setModal, onError } = desk;
  const mailAction = useMailAction();
  const menuEl = useRef<HTMLDivElement>(null);
  const { trigger, ...target } = menu;
  const goalId = target.task?.goal?.goalId;
  useLayoutEffect(() => {
    const el = menuEl.current;
    if (!el) return;
    const pos = trigger.getBoundingClientRect();
    el.style.left = String(Math.max(6, Math.min(window.innerWidth - el.offsetWidth - 6, pos.right - el.offsetWidth))) + "px";
    el.style.top =
      String(
        Math.max(6, pos.bottom + el.offsetHeight + 8 > window.innerHeight ? pos.top - el.offsetHeight - 4 : pos.bottom + 4),
      ) + "px";
    el.querySelector("button")?.focus();
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !el.contains(event.target) && !trigger.contains(event.target)) setMenu(null);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [trigger, setMenu]);
  const act = (kind: "rename" | "archive" | "delete") => {
    setMenu(null);
    trigger.focus();
    if (kind === "archive") void manageChatTarget(desk, target, kind).catch(onError);
    else setModal({ kind, ...target });
  };
  return (
    <div
      id="item-menu"
      role="menu"
      ref={menuEl}
      onKeyDown={(e) => {
        const choices = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = choices.findIndex((button) => button === document.activeElement);
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          choices[(index + (e.key === "ArrowUp" ? choices.length - 1 : 1)) % choices.length]?.focus();
        }
      }}
    >
      <button role="menuitem" type="button" onClick={() => act("rename")}>
        <PencilSimpleIcon />
        {t("desk.edit")}
      </button>
      {goalId && (
        <button
          role="menuitem"
          type="button"
          onClick={() => {
            desk.setScheduleTarget({ initialGoalId: goalId, initialGroupId: target.group.workbenchId });
            desk.go("automations");
          }}
        >
          <ClockClockwiseIcon />
          {t("desk.automations")}
        </button>
      )}
      {target.task?.mail?.replyId && <button type="button" role="menuitem" onClick={() => {
        setMenu(null);
        if (target.task?.mail) void mailAction(target.task.mail,"hide");
      }}><EyeSlashIcon />{t("mail.hide")}</button>}
      <button role="menuitem" type="button" onClick={() => act("archive")}>
        <ArchiveIcon />
        {t("desk.archive")}
      </button>
      <button role="menuitem" type="button" className="danger" onClick={() => act("delete")}>
        <TrashIcon />
        {t("desk.delete")}
      </button>
    </div>
  );
}

function Features() {
  const { go, api, setScheduleTarget, setTasksArchived } = useDesk();
  return (
    <>
      <Row icon={<UsersThreeIcon />} title={t("desk.agentDirectory")} onClick={() => go("agents")} />
      <Row icon={<PlugIcon />} title={t("desk.modelConnections")} onClick={() => go("models")} />
      <Row
        icon={<ClockClockwiseIcon />}
        title={t("desk.automations")}
        onClick={() => {
          setScheduleTarget(undefined);
          go("automations");
        }}
      />
      <Row icon={<DevicesIcon />} title={t("settings.deviceConnections")} onClick={() => go("connections")} />
      <Row icon={<ChartBarIcon />} title={t("desk.statistics")} onClick={() => go("statistics")} />
      <Row
        icon={<ArchiveIcon />}
        title={t("desk.archive")}
        onClick={() => {
          setTasksArchived(false);
          go("archive");
        }}
      />
      <Row icon={<GearSixIcon />} title={t("desk.settings")} onClick={() => go("settings")} />
      <Row
        icon={<SignOutIcon />}
        title={t("settings.signOut")}
        onClick={() => void api.logout().finally(() => window.location.reload())}
      />
    </>
  );
}

export function Scenes() {
  const desk = useDesk();
  return (
    <div className="scene-menu">
      {starterScenes.map((scene) => (
        <Row
          key={scene.id}
          icon={<Team ids={scene.roles.map((id) => "scenario_starter_" + id)} size={28} />}
          title={t(`starters.${scene.id}.title`)}
          hint={
            t(`starters.${scene.id}.hint`) +
            " · " +
            scene.roles
              .map((role) => desk.members.find((p) => p.partnerId === "scenario_starter_" + role)?.displayName)
              .filter(Boolean)
              .join("、")
          }
          end={<small>{t("desk.try")}</small>}
          onClick={() => tryScene(desk, scene)}
        />
      ))}
    </div>
  );
}

function DialogBody({ modal }: { modal: Modal }) {
  const desk = useDesk();
  const { group, setModal, go, groups, members, beginCreate, all, focusInput } = desk;
  const draft = useEditorDraft(desk);
  const [busy, wait] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [query, search] = useState("");
  const [edit, setEdit] = useState(() =>
    "group" in modal ? (modal.task?.title ?? modal.group.fullName ?? modal.group.name) : "",
  );
  const invalid = !edit.trim() || edit.trim().length > CONVERSATION_TITLE_MAX_LENGTH;
  if (modal.kind === "preview") return <ArchivePreview task={modal.task} />;
  const close = () => {
    setModal(null);
    desk.setError("");
  };
  if ("group" in modal) {
    const confirm = async (newName?: string, profile?: GroupProfileChange) => {
      if (busy) return;
      wait(true);
      desk.setError("");
      try {
        await manageChatTarget(desk, modal, modal.kind, newName, profile);
        if (modal.kind === "delete") modal.onDeleted?.();
        if (mounted.current) close();
      } catch (error) {
        desk.onError(error);
      } finally {
        wait(false);
      }
    };
    if (modal.kind === "delete") {
      const count = modal.group.taskCount ?? all.filter(item => item.group.workbenchId === modal.group.workbenchId).length;
      return (
        <>
          <p>{modal.task ? t("desk.deleteTask") : count ? t("desk.deleteGroup", { n: count }) : t("desk.deleteEmptyGroup")}</p>
          <div className="files-kept"><FolderOpenIcon aria-hidden />{t("desk.filesKept")}</div>
          <div className="actions">
            <button type="button" className="pill" data-focus onClick={close}>
              {busy ? t("desk.close") : t("desk.cancel")}
            </button>
            <button type="button" className="pill destructive" aria-busy={busy} disabled={busy} onClick={() => void confirm()}>
              {busy ? t("desk.deleting") : t("desk.delete")}
            </button>
          </div>
        </>
      );
    }
    if (!modal.task) return <GroupProfileEditor group={modal.group} busy={busy} onCancel={close} onSave={confirm} />;
    return (
      <form
        id="edit-title"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid) void confirm(edit.trim());
        }}
      >
        <input
          aria-label={t("desk.edit")}
          name="title"
          required
          data-focus
          aria-invalid={invalid}
          value={edit}
          onChange={(event) => setEdit(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
        />
        {invalid && <p role="alert">{t("desk.invalidTitle")}</p>}
        <div className="actions">
          <button type="button" className="pill" onClick={close}>
            {t("desk.cancel")}
          </button>
          <button type="submit" className="pill primary" disabled={busy || invalid}>
            {t("desk.save")}
          </button>
        </div>
      </form>
    );
  }
  if (modal.kind === "join") {
    const join = async (room: ChatGroup) => {
      if (busy) return;
      wait(true);
      try {
        await desk.api.manageChat({ action: "invite", workbenchId: room.workbenchId, partnerIds: modal.partnerIds });
        await desk.refresh();
        if (desk.stillHere()) {
          desk.open(room);
          desk.setDrawer({ type: "info" });
        }
      } catch (reason) {
        desk.onError(reason);
      } finally {
        wait(false);
      }
    };
    return (
      <>
        <Row
          title={t("desk.newGroup")}
          icon={<PlusIcon />}
          onClick={() => beginCreate({ partnerIds: modal.partnerIds, text: modal.example ?? modal.title })}
        />
        {groups
          .filter((g) => !g.archived)
          .map((room) => {
            const included = modal.partnerIds.every((id) => room.partnerIds.includes(id));
            return (
              <Row
                key={room.workbenchId}
                title={room.name}
                hint={included ? t("desk.alreadyMember") : room.scopeSummary}
                icon={<GroupFace ids={room.partnerIds} size={34} />}
                onClick={() => (included ? desk.open(room) : void join(room))}
              />
            );
          })}
      </>
    );
  }
  if (modal.kind === "features") return <Features />;
  if (modal.kind === "scenes") return <Scenes />;
  if (modal.kind === "members" && group) {
    const otherGroups = groups.filter(g => g.workbenchId !== group.workbenchId && !g.archived);
    const names = new Set<string>();
    const ambiguous = new Set<string>();
    for (const room of otherGroups) {
      if (names.has(room.name)) ambiguous.add(room.name);
      names.add(room.name);
    }
    return (
      <>
        {groupMembers(group, members).map((person) => (
          <Row
            key={person.partnerId}
            title={person.displayName}
            hint={person.description ?? person.engine}
            icon={<Face id={person.partnerId} />}
            onClick={() => mention(desk, person.partnerId)}
          />
        ))}
        <Row
          title={t("desk.invite")}
          icon={<PlusIcon />}
          onClick={() => {
            close();
            desk.setDrawer({ type: "invite" });
          }}
        />
        {!desk.data?.legacy && otherGroups.length > 0 && <section className="other-rooms">
          <div><b>{t("mail.other")}</b><small>{t("mail.inChat")}</small></div>
          {otherGroups.map(room => <Row key={room.workbenchId} title={room.name} end={<EnvelopeSimpleIcon />}
            {...(ambiguous.has(room.name) ? { hint: room.scopeSummary || room.partnerIds.map(id => members.find(m => m.partnerId === id)?.displayName).filter(Boolean).join("、") } : {})}
            icon={<GroupFace size={34} ids={room.partnerIds} />}
            onClick={() => {
              const next = { ...draft, text: addressedBody(draft.text,room.name) ?? draft.text, mailTo: room.workbenchId, newTask: false };
              delete next.mention;
              delete next.mentionWork;
              desk.setDrafts(previous => ({ ...previous, [desk.scope]: next }));
              close();
              focusInput();
            }} />)}
        </section>}
      </>
    );
  }
  if (modal.kind === "options" && group)
    return (
      <>
        <Row
          title={t("desk.workspace")}
          icon={<FolderOpenIcon />}
          onClick={() => {
            close();
            desk.setDrawer({ type: "workspace" });
          }}
        />
        <Row
          title={t("desk.newChat")}
          hint={t("desk.chatHint")}
          icon={<PlusIcon />}
          onClick={() => {
            close();
            desk.setDirectGroup(group.workbenchId);
            desk.closePanel();
          }}
        />
        <Row title={t("desk.mainModel")} icon={<GearSixIcon />} onClick={() => go("settings")} />
      </>
    );
  const question = modal.question;
  const selected = question ? (desk.proposedRooms[questionKey(question)] ?? question.workbenchId) : draft.to;
  const available = groups.filter((room) => !room.archived);
  const choose = (room?: ChatGroup, chat = false) => {
    if (question) {
      void routeAnswer(desk, question, room);
      return;
    }
    desk.setDrafts((old) => {
      const next = { ...draft, onlyChat: chat };
      if (room) next.to = room.workbenchId;
      else delete next.to;
      return { ...old, home: next };
    });
    close();
    focusInput();
  };
  return (
    <>
      {!question && <Row title={t("desk.auto")} icon={<JoiArt size={28} />} onClick={() => choose()} />}
      {(!question || !("inputId" in question)) && (
        <Row title={t("desk.onlyChat")} icon={<JoiArt size={28} />} onClick={() => choose(undefined, true)} />
      )}
      {available.length > 0 && (
        <input
          type="search"
          placeholder={t("desk.search")}
          aria-label={t("desk.search")}
          value={query}
          onChange={(event) => search(event.target.value)}
        />
      )}
      <div className="pick-destination">
        {available
          .filter((room) => room.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
          .map((room) => (
            <Row
              key={room.workbenchId}
              icon={<GroupFace ids={room.partnerIds} size={28} />}
              title={room.name}
              hint={room.scopeSummary}
              onClick={() => choose(room)}
              end={selected === room.workbenchId ? <CheckIcon /> : undefined}
            />
          ))}
      </div>
      <Row
        icon={<PlusIcon />}
        title={t("desk.newGroup")}
        onClick={() =>
          question ? createForChoice(desk, question) : beginCreate({ text: "", partnerIds: [], route: true })
        }
      />
    </>
  );
}

function Dialog({ title, children }: { title: string; children: ReactNode }) {
  const { setModal, error, setError } = useDesk();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => {
    setModal(null);
    setError("");
  };
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    el.querySelector<HTMLInputElement>("[data-focus]")?.focus();
    return () => {
      if (typeof el.close === "function") el.close();
    };
  }, []);
  return (
    <dialog
      id="dialog"
      aria-labelledby="desk-dialog"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          const b = e.currentTarget.getBoundingClientRect();
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close();
        }
      }}
    >
      <div className="line modal-title">
        <h2 id="desk-dialog" className="grow">
          {title}
        </h2>
        <button type="button" className="icon" aria-label={t("desk.close")} onClick={close}>
          <XIcon />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {children}
    </dialog>
  );
}

export function ChatDialog({ modal }: { modal: Modal }) {
  const title =
    "group" in modal
      ? modal.kind === "rename"
        ? t(modal.task ? "desk.edit" : "desk.editGroup")
        : t("desk.deleteTitle", { name: modal.task?.title ?? modal.group.name })
      : modal.kind === "preview"
        ? modal.task.title
        : modal.kind === "join"
          ? t("desk.joinTitle", { name: modal.title })
          : t(
              (
                {
                  features: "desk.menu",
                  scenes: "desk.scenes",
                  members: "desk.members",
                  route: "desk.choose",
                  choose: "desk.chooseTarget",
                  options: "desk.options",
                  direct: "desk.newChat",
                } as const
              )[modal.kind],
            );
  return (
    <Dialog title={title}>
      <DialogBody modal={modal} />
    </Dialog>
  );
}

export function DeskArchive() {
  const desk = useDesk();
  const { data, api, groups, tasksArchived, setTasksArchived, onError, all } = desk;
  const [search, setSearch] = useState("");
  const query = search.toLocaleLowerCase().trim();
  const searchInput = useRef<HTMLInputElement>(null);
  const [past, setPast] = useState<ConversationSummaryDto[] | null>(null);
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let dead = false;
    void api
      .listConversations(true)
      .then((response) => {
        if (!dead) setPast(response.items);
      })
      .catch(() => {
        if (!dead) fail(true);
      });
    return () => {
      dead = true;
    };
  }, [api, attempt]);
  const archived = groups.filter((room) => room.archived && room.name.toLocaleLowerCase().includes(query));
  const archivedTasks = useMemo(() => [
    ...all.filter(item => item.archived),
    ...(data && past?.length ? taskList({
      ...data, chat: { ...data.chat, goals: [], reports: [] }, feed: { ...data.feed, goals: [] }, conversations: past,
    }) : []),
  ], [all, data, past]);
  const tasks = archivedTasks.filter(item => [item.title, item.group.name].some(value => value.toLocaleLowerCase().includes(query)));
  const removePast = (task: DeskTask) => {
    if (task.conversation) setPast(old => old?.filter(item => item.conversationId !== task.conversation?.conversationId) ?? null);
  };
  const restore = async (room: ChatGroup, task?: DeskTask) => {
    try {
      await manageChatTarget(desk, { group: room, ...(task ? { task } : {}) }, "restore");
      if (task) removePast(task);
      if (task && room.archived) setTasksArchived(true);
    } catch (error) {
      onError(error);
    }
  };
  return (
    <div className="page archive-page">
      <h1>{t("desk.archive")}</h1>
      <div className="tabs">
        <button
          type="button"
          aria-pressed={!tasksArchived}
          className={!tasksArchived ? "active" : ""}
          onClick={() => setTasksArchived(false)}
        >
          {t("desk.tasks")}
        </button>
        <button
          type="button"
          aria-pressed={tasksArchived}
          className={tasksArchived ? "active" : ""}
          onClick={() => setTasksArchived(true)}
        >
          {t("desk.groups")}
        </button>
      </div>
      <input
        ref={searchInput}
        className="archive-search"
        type="search"
        aria-label={t("desk.archiveSearch")}
        placeholder={t("desk.archiveSearch")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {failed && !tasksArchived && (
        <button
          type="button"
          className="pill"
          onClick={() => {
            fail(false);
            retry((i) => i + 1);
          }}
        >
          {t("desk.retry")}
        </button>
      )}
      {!tasksArchived && !past && !failed && !tasks.length && <p role="status">{t("desk.loading")}</p>}
      {!(tasksArchived ? archived.length : tasks.length) && (tasksArchived || past) && (
        query ? (
          <Blank title={t("desk.archiveNoMatch")}>
            <button type="button" className="pill" onClick={() => { setSearch(""); searchInput.current?.focus(); }}>
              {t("desk.clear")}
            </button>
          </Blank>
        ) : (
          <Blank title={t("desk.archivedEmpty")} hint={t(tasksArchived ? "desk.archiveGroupsHint" : "desk.archiveTasksHint")} />
        )
      )}
      {tasksArchived
        ? archived.map((room) => (
            <div className="row" key={room.workbenchId}>
              <GroupFace ids={room.partnerIds} />
              <span className="grow">
                <strong>{room.name}</strong>
                <small>{room.scopeSummary}</small>
              </span>
              <button className="pill" type="button" onClick={() => void restore(room)}>
                {t("desk.restore")}
              </button>
            </div>
          ))
        : tasks.map((item) => (
            <div className="row" key={item.key}>
              <GroupFace ids={item.participantIds.length ? item.participantIds : item.group.partnerIds} />
              <button
                type="button"
                className="grow archive-open"
                aria-label={item.title}
                onClick={() => desk.setModal({ kind: "preview", task: item })}
              >
                <strong>{item.title}</strong>
                <small>
                  {item.group.name} · {item.summary || new Date(item.updatedAt).toLocaleString(desk.locale)}
                </small>
              </button>
              <Badge state={item.state} />
              <div className="actions">
                <button className="pill" type="button" onClick={() => void restore(item.group, item)}>
                  {t("desk.restore")}
                </button>
                <button
                  type="button"
                  className="icon"
                  aria-label={t("desk.delete")}
                  title={t("desk.delete")}
                  onClick={() => desk.setModal({ kind: "delete", group: item.group, task: item, onDeleted: () => removePast(item) })}
                >
                  <TrashIcon />
                </button>
              </div>
            </div>
          ))}
    </div>
  );
}
