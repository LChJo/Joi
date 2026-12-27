import {
  ArrowRightIcon,
  CaretDownIcon,
  ChatsCircleIcon,
  ClipboardTextIcon,
  DotsThreeIcon,
  FolderOpenIcon,
  ListIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SidebarIcon,
  SquaresFourIcon,
  StackIcon,
  TrayIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import { CHAT_CARD_PAGE } from "../shared/desktop-chat";
import { memo, useState, useSyncExternalStore, useId, useMemo, type ReactNode } from "react";
import type { ChatGroup } from "../shared/desktop-chat";
import { Badge, Blank, GroupFace, JoiArt, Row, Team } from "./ChatIdentity";
import {
  activeSections,
  activeTask,
  completedTask,
  deskTime,
  groupPurpose,
  hasQuestion,
  taskOrderKey,
  type DeskTask,
  type GroupTool,
} from "./desktop-tasks";
import { useDesk } from "./useDesktopChat";
import { useHorizontalSelection, useTabPan } from "./useHorizontalSelection";
import { MailEntry, MailTaskIcon } from "./ChatMail";
import { TaskSwitcher } from "./TaskSwitcher";
import { ChatPanel } from "./SplitHandle";
import { applyHistoryOrder } from "./useConversationHistoryOrder";
import { t, useI18n } from "./i18n";

function More({ group, task }: { group: ChatGroup; task?: DeskTask }) {
  const { setMenu, menu } = useDesk();
  const triggerId = useId();
  return (
    <button
      type="button"
      id={triggerId}
      className="item-more"
      aria-haspopup="menu"
      aria-expanded={menu?.trigger.id === triggerId}
      aria-label={t("desk.more", { name: task?.title ?? group.name })}
      onClick={(event) =>
        setMenu(menu?.trigger === event.currentTarget ? null : { group, ...(task ? { task } : {}), trigger: event.currentTarget })
      }
    >
      <DotsThreeIcon aria-hidden weight="bold" />
    </button>
  );
}

function Preview({ tasks, room }: { tasks: DeskTask[]; room: ChatGroup }) {
  const waiting = tasks.filter(hasQuestion);
  const sections = activeSections(tasks);
  const last = tasks[0];
  if (waiting.length || sections.length)
    return (
      <small>
        {waiting.length > 0 && <em>{t("desk.pending", { n: waiting.length })}</em>}
        {sections.map(({ state, items, countLabel }, i) => (
          <em key={state} className="live">
            {(waiting.length > 0 || i > 0) && " · "}
            {t(countLabel, { n: items.length })}
          </em>
        ))}
        {sections.length + Number(!!waiting.length) === 1 && " · " + (waiting[0]?.title ?? sections[0]?.items[0]?.title ?? "")}
      </small>
    );
  return (
    <small>
      {last
        ? [last.title, last.summary].filter(Boolean).join(" · ")
        : groupPurpose(room) || t("desk.groupCount", { n: room.partnerIds.length })}
    </small>
  );
}

const noTasks: DeskTask[] = [];
const GroupSummary = memo(function GroupSummary({ room, tasks }: { room: ChatGroup; tasks: DeskTask[] }) {
  useI18n();
  return <>
    <GroupFace ids={room.partnerIds} working={tasks.some(task => task.state === "running")} />
    <span className="grow">
      <span className="line">
        <strong>{room.name}</strong>
        <time>{deskTime(tasks[0]?.updatedAt ?? room.updatedAt)}</time>
      </span>
      <Preview tasks={tasks} room={room} />
    </span>
  </>;
});

export function Rail({ status }: { status: ReactNode }) {
  const desk = useDesk();
  const { group, page, home, open, active, groups, order, sortable, railSearch } = desk;
  const search = useSyncExternalStore(railSearch.subscribe, railSearch.read);
  const changeSearch = railSearch.write;
  const { rooms, byGroup, roomIds } = useMemo(() => {
    const byGroup = new Map<string, DeskTask[]>();
    for (const item of [...active].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const bucket = byGroup.get(item.group.workbenchId) ?? [];
      bucket.push(item);
      byGroup.set(item.group.workbenchId, bucket);
    }
    const updatedAt = (room: ChatGroup) => byGroup.get(room.workbenchId)?.[0]?.updatedAt ?? room.updatedAt;
    const rooms = applyHistoryOrder(
      groups.filter((g) => !g.archived).sort((a, b) => updatedAt(b).localeCompare(updatedAt(a))),
      order.workbenches,
      (item) => item.workbenchId,
    );
    return { rooms, byGroup, roomIds: rooms.map(room => room.workbenchId) };
  }, [active, groups, order.workbenches]);
  const query = search.trim().toLocaleLowerCase();
  const visible = query ? rooms.filter(g => g.name.toLocaleLowerCase().includes(query)) : rooms;
  const visibleIds = query ? visible.map(room => room.workbenchId) : roomIds;
  return (
    <ChatPanel panel="rail">
      <div className="rail-head">
        <button
          type="button"
          className="pinned"
          aria-label={t("desk.talk")}
          aria-current={!group && page === "chat" ? "page" : undefined}
          onClick={home}
        >
          <JoiArt size={60} />
          <span className="grow">
            <b>Joi</b>
            <small>
              {t("desk.tap")} <ArrowRightIcon />
            </small>
          </span>
          <span className="chat-mark">
            <ChatsCircleIcon />
          </span>
        </button>
        <div className="search">
          <MagnifyingGlassIcon aria-hidden />
          <input
            type="search"
            id="search"
            placeholder={t("desk.search")}
            aria-label={t("desk.search")}
            value={search}
            onChange={(event) => changeSearch(event.target.value)}
          />
        </div>
        <div className="line label">
          <span>{t("desk.groups")}</span>
          <button type="button" className="start-chat" onClick={() => desk.beginCreate()}>
            <PlusIcon aria-hidden />
            {t("desk.newGroup")}
          </button>
        </div>
      </div>
      <nav id="groups" aria-label={t("desk.groups")}>
        {visible.map((g) => (
          <div className="group-item" key={g.workbenchId}>
            <button
              type="button"
              title={g.name}
              aria-label={g.name}
              aria-current={group === g && page === "chat" ? "page" : undefined}
              className={"group" + (group === g && page === "chat" ? " selected" : "")}
              onClick={() => open(g)}
              {...sortable("workbenches", g.workbenchId, roomIds, visibleIds)}
            >
              <GroupSummary room={g} tasks={byGroup.get(g.workbenchId) ?? noTasks} />
            </button>
            <MailEntry group={g} shortcut />
            <More group={g} />
          </div>
        ))}
        {!visible.length &&
          (search ? (
            <Blank title={t("desk.noMatch")}>
              <button type="button" className="pill" onClick={() => changeSearch("")}>
                {t("desk.clear")}
              </button>
            </Blank>
          ) : (
            <p className="rail-hint">{t("desk.noGroups")}</p>
          ))}
      </nav>
      {status}
      <RailFoot />
    </ChatPanel>
  );
}

export function RailFoot() {
  const desk = useDesk();
  const version = import.meta.env.JOI_VERSION as string | undefined;
  return (
    <div className="rail-foot">
      <button type="button" className="feature-menu" onClick={() => desk.setModal({ kind: "features" })}>
        <SquaresFourIcon aria-hidden />
        {t("desk.menu")}
      </button>
      <span className="spacer" />
      {version && (
        <button type="button" className="app-version" onClick={() => desk.go("version")}>
          v{version}
        </button>
      )}
    </div>
  );
}
const buttons = [
  ["goal", SidebarIcon, "desk.currentGoal"],
  ["goals", StackIcon, "desk.tasks"],
  ["workspace", FolderOpenIcon, "desk.workspace"],
  ["info", UsersThreeIcon, "desk.info"],
  ["requirements", ClipboardTextIcon, "desk.requirements"],
] as const;

export function GroupTools() {
  const { panel, closePanel, setDrawer } = useDesk();
  const active: GroupTool =
    panel.type === "goals" || panel.type === "workspace" || panel.type === "requirements"
      ? panel.type
      : ["context", "invite", "info", "evolution"].includes(panel.type)
        ? "info"
        : "goal";
  return (
    <nav className="group-tools" aria-label={t("desk.groupTools")}>
      {buttons.map(([key, Icon, label]) => (
        <button
          type="button"
          key={key}
          title={t(label)}
          aria-label={t(label)}
          aria-pressed={panel.type !== "closed" && active === key}
          onClick={() => (key === panel.type ? closePanel() : setDrawer({ type: key }))}
        >
          <Icon aria-hidden />
          <span>{t(key === "goal" ? "desk.goal" : label)}</span>
        </button>
      ))}
    </nav>
  );
}

function Tabs() {
  const { group, available, current, openTask, sortable } = useDesk();
  const tabs = useHorizontalSelection<HTMLElement>(current?.key, available.length, current && available.indexOf(current));
  const pan = useTabPan();
  if (!available.length || !group) return null;
  const taskIds = available.map(taskOrderKey);
  const long = available.length >= 8;
  const choose = (item: DeskTask) => {
    if (item !== current) openTask(item);
    requestAnimationFrame(() => {
      const tab = tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  };
  return (
    <div className="flow-bar">
      <nav
        ref={tabs}
        className={long ? "flow-tabs long" : "flow-tabs"}
        {...pan}
        role="tablist"
        aria-label={t("desk.taskTabs")}
        onWheel={(event) => {
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        {available.map((item) => (
          <div key={item.key} className="flow-item">
            <button
              type="button"
              role="tab"
              className="flow-tab"
              aria-selected={item === current}
              aria-current={item === current ? "page" : undefined}
              onClick={() => openTask(item)}
              title={item.title + " · " + t(`desk.${item.state}`)}
              {...sortable(group.workbenchId, taskOrderKey(item), taskIds, taskIds)}
            >
              <span className={"flow-dot " + item.state} aria-label={t(`desk.${item.state}`)} />
              {item.mail && <MailTaskIcon />}
              <span>{item.title}</span>
            </button>
            <More group={group} task={item} />
          </div>
        ))}
      </nav>
      {available.length > 1 && <TaskSwitcher ids={taskIds} searchable={long} choose={choose} />}
    </div>
  );
}

export function ChatHeader() {
  const desk = useDesk();
  const memberCountId = useId();
  const { group, showRail, panelOpen, panel, pendingCount, expandActivity, waitTasks, waitHome, unassigned } = desk;
  const activity = panel.type === "activity";
  const locateFirst = () => {
    const first = waitHome[0] ?? unassigned[0];
    if (first) desk.jump("requestId" in first ? first.requestId : first.inputId);
    else if (waitTasks[0]) desk.jump(waitTasks[0].key, waitTasks[0]);
    else desk.jump("changes");
  };
  const header = (
    <header>
      <button className="icon mobile" type="button" aria-label={t("desk.list")} onClick={() => showRail(true)}>
        <ListIcon />
      </button>
      {desk.page === "create" ? (
        <>
          <b>{t("desk.newGroup")}</b>
          <span className="spacer" />
          <button
            type="button"
            className="link"
            onClick={() => {
              if (desk.creation.directory) void desk.api.chooseGroupDirectory(desk.creation.directory.selectionId, true).catch(() => undefined);
              desk.setCreation({ text: "", partnerIds: [] });
              desk.go("chat");
            }}
          >
            {t("desk.cancel")}
          </button>
        </>
      ) : group ? (
        <>
          <div className="room-title">
            <button type="button" className="room-link" title={group.name} aria-label={group.name + " · " + t("desk.info")}
              aria-describedby={memberCountId} onClick={() => desk.setDrawer({ type: "info" })}>
              <GroupFace ids={group.partnerIds} size={32} />
              <b>{group.name}</b>
              <small id={memberCountId}>{t("desk.groupCount", { n: group.partnerIds.length })}</small>
              <CaretDownIcon aria-hidden />
            </button>
            <More group={group} />
          </div>
          <span className="spacer" />
          {!panelOpen && <GroupTools />}
          <MailEntry group={group} />
        </>
      ) : (
        <>
          <b>Joi</b>
          <span className="spacer" />
          {(!activity || pendingCount > 0) && (
            <button
              type="button"
              className={"inbox " + (pendingCount ? "attention" : "activity-empty")}
              aria-label={activity ? t("desk.waitForYou") : t("desk.activity")}
              aria-expanded={activity}
              onClick={activity ? locateFirst : expandActivity}
            >
              <TrayIcon />
              {!activity && t("desk.activity")}
              {pendingCount > 0 && <span>{t("desk.pending", { n: pendingCount })}</span>}
              {!activity && <CaretDownIcon />}
            </button>
          )}
          <MailEntry />
        </>
      )}
    </header>
  );
  return (
    <>
      {header}
      {desk.page === "chat" && group && <Tabs key={group.workbenchId} />}
    </>
  );
}

export function TaskRow({ item }: { item: DeskTask }) {
  const desk = useDesk();
  const names = item.participantIds
    .map((id) => desk.members.find((p) => p.partnerId === id)?.displayName)
    .filter(Boolean)
    .join("、");
  const ask = item.goal?.questions?.find((q) => q.status === "ACTIVE");
  if (hasQuestion(item) && ask?.sourceName === "Joi")
    return (
      <Row
        title={ask.question}
        hint={["Joi", item.group.name, item.title].join(" · ")}
        icon={<JoiArt size={27} />}
        end={<Badge state="wait" />}
        onClick={() => desk.jump(item.key, item)}
      />
    );
  return (
    <Row
      title={item.title}
      hint={[item.group.name, names].filter(Boolean).join(" · ")}
      icon={item.participantIds.length ? <Team ids={item.participantIds} size={27} /> : <JoiArt size={27} />}
      end={<>{item.mail && <MailTaskIcon />}<Badge state={item.state} /></>}
      onClick={() => (hasQuestion(item) ? desk.jump(item.key, item) : desk.openTask(item))}
    />
  );
}

export function Activity() {
  const [shown, setShown] = useState(CHAT_CARD_PAGE);
  const { closePanel, active, waitTasks, waitHome, unassigned, pendingCount, jump, data } = useDesk();
  const sections = activeSections([...active].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  const completed = active.filter(completedTask).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const rest = active.filter((task) => !completedTask(task) && !activeTask(task) && !hasQuestion(task));
  const changes = data?.feed.workbenchChanges ?? [];
  return (
    <>
      <div className="line drawer-head activity-heading">
        <h2 className="grow">
          <button type="button" aria-expanded="true" aria-controls="activity-items" onClick={closePanel}>
            {t("desk.activity")}
            <CaretDownIcon />
          </button>
        </h2>
      </div>
      <div id="activity-items" className="drawer-body">
        {pendingCount > 0 && (
          <h3>
            {t("desk.waitForYou")} · {pendingCount}
          </h3>
        )}
        {waitHome.map((message) => (
          <Row
            key={message.requestId}
            title={message.reply ?? t("desk.chooseTarget")}
            hint={["Joi", data?.chat.groups.find((g) => g.workbenchId === message.fromGroup)?.name].filter(Boolean).join(" · ")}
            icon={<JoiArt size={27} />}
            end={<Badge state="wait" />}
            onClick={() => jump(message.requestId)}
          />
        ))}
        {unassigned.map((message) => (
          <Row
            key={message.inputId}
            title={message.clarificationPrompt ?? t("desk.chooseTarget")}
            hint="Joi"
            icon={<JoiArt size={27} />}
            end={<Badge state="wait" />}
            onClick={() => jump(message.inputId)}
          />
        ))}
        {changes.map((change) => (
          <Row
            key={change.requestId}
            title={change.reason}
            hint="Joi"
            icon={<JoiArt size={27} />}
            onClick={() => jump("changes")}
          />
        ))}
        {waitTasks.map((item) => (
          <TaskRow key={item.key} item={item} />
        ))}
        {sections.flatMap(({ state, title, items }) => [
          <h3 key={state}>
            {title} · {items.length}
          </h3>,
          ...items.map((item) => <TaskRow key={item.key} item={item} />),
        ])}
        {rest.length > 0 && <h3>{t("desk.unknown")}</h3>}
        {rest.map((item) => (
          <TaskRow key={item.key} item={item} />
        ))}
        {completed.length > 0 && <h3>{t("desk.recent")}</h3>}
        {completed.slice(0, shown).map((item) => (
          <TaskRow key={item.key} item={item} />
        ))}
        {completed.length > shown && <button type="button" className="link" onClick={() => setShown(n => n + CHAT_CARD_PAGE)}>
          {t("home.loadMoreResults")}
        </button>}
        {!pendingCount && !active.length && <Blank title={t("desk.emptyActivity")} hint={t("desk.emptyActivityHint")} />}
      </div>
    </>
  );
}
