import { noteOwner } from "./useChatSend";
import { CaretDownIcon, ChatsCircleIcon, ArrowBendUpLeftIcon, PaperclipIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Face } from "./ChatIdentity";
import { t } from "./i18n";
import { useDesk, type Supplement } from "./useDesktopChat";
import { JoiTurn, Mine } from "./ChatQuestions";
import { CardTime } from "./CardTime";
import { ReplyRequirements } from "./TaskRequirements";

export function SentFiles({ files }: { files?: readonly string[] | undefined }) {
  return files?.map((name, index) => (
    <span key={index} className="sent-file">
      <PaperclipIcon />
      {name}
    </span>
  ));
}

function acknowledged(item: Supplement) {
  if (item.deferred) return t("desk.onResume");
  if (item.question) return t("desk.answered");
  if (item.status === "REVIEWED") return t("desk.reviewed");
  if (item.status === "REVIEWING") return t("desk.reviewing");
  if (item.status === "UNREVIEWED") return t("desk.unreviewed");
  return t("desk.received");
}

function DeliveryReceipt({ item }: { item: Supplement }) {
  const { scoped, members } = useDesk();
  const target = item.target;
  if (!target || item.question || item.deferred || (!target.runId && !item.receivedAt)) return null;
  const member = scoped?.task.assignments.find(
    (work) => work.partnerId === target.partnerId && work.workId === target.workId && work.runId === target.runId,
  );
  const name = member?.name ?? members.find((person) => person.partnerId === target.partnerId)?.displayName ?? t("desk.agent");
  return <small className="note-receipt">{t(item.receivedAt ? "desk.receiptMember" : "desk.receiptUnknown", { name })}</small>;
}

export function Discussion({ items, summary = false }: { items: Supplement[]; summary?: boolean }) {
  const { locale } = useDesk();
  const [open, toggle] = useState(false);
  const id = useId();
  if (!items.length) return null;
  const log = (
    <ol id={id} hidden={!open} aria-label={t("desk.discussionLabel")} className="discussion-log">
      {open &&
        items.map((item) => (
          <li key={item.interjectionId}>
            <div className="log-kind">
              {t(item.question ? "desk.replyKind" : "desk.noteKind")}
              <time dateTime={item.acceptedAt}>
                {new Date(item.acceptedAt).toLocaleString(locale, {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            </div>
            {item.question && (
              <div className="log-line">
                <b>{item.question.name}</b>
                <span>{item.question.prompt}</span>
              </div>
            )}
            <div className="log-line">
              <b>{t("desk.myName")}</b>
              <span>
                {item.text}
                <SentFiles files={item.files} />
              </span>
            </div>
            <ReplyRequirements entries={item.requirements} />
            {item.question ? (
              <small>{acknowledged(item)}</small>
            ) : (
              <div className="log-line">
                <b>Joi</b>
                <span>{acknowledged(item)}</span>
              </div>
            )}
            <DeliveryReceipt item={item} />
            {item.target && !!item.files?.length && <small>{t("desk.fileReview")}</small>}
          </li>
        ))}
    </ol>
  );
  if (summary)
    return (
      <details onToggle={(e) => toggle(e.currentTarget.open)}>
        <summary>{t("desk.notesSummary", { n: items.length })}</summary>
        {log}
      </details>
    );
  return (
    <div className="discussion">
      <button type="button" aria-expanded={open} aria-controls={id} className="discussion-toggle" onClick={() => toggle(!open)}>
        <ChatsCircleIcon />
        <b>{t("desk.notes", { n: items.length })}</b>
        <span>{open ? t("desk.fold") : items.at(-1)?.text}</span>
        <CaretDownIcon />
      </button>
      {log}
    </div>
  );
}

function reading(thread: HTMLElement) {
  const selection = window.getSelection();
  return (
    document.hidden ||
    !!thread.querySelector(".exchange :is(.bubble,.reply-requirements,.fold-now,.byline):hover,.exchange:focus-within") ||
    !!(
      selection &&
      !selection.isCollapsed &&
      Array.from(thread.querySelectorAll(".exchange")).some((node) => selection.containsNode(node, true))
    )
  );
}

function motionTarget(node: HTMLElement, entrance: HTMLElement | undefined, area: DOMRect) {
  const start = node.getBoundingClientRect();
  const end = entrance?.getBoundingClientRect();
  const fly = end && end.top < area.bottom && end.bottom > area.top;
  const transform = fly
    ? `translate(${String(end.left + end.width / 2 - start.left - start.width / 2)}px,${String(end.bottom - start.top - start.height / 2)}px) scale(.2)`
    : "scale(.94)";
  return node.animate(
    [
      { opacity: 1, transform: "none" },
      { opacity: 0, transform },
    ],
    { duration: 310, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
  );
}

function FoldControl({ items }: { items: Supplement[] }) {
  const desk = useDesk();
  const { modal, menu, railOpen, panelOpen, wide, foldTimes, stream, setFolded, scope } = desk;
  const covered = !!modal || !!menu || railOpen || (panelOpen && !wide);
  const targets = items.map((item) => ({ item, owner: noteOwner(desk, item) }));
  const automatic = targets.filter(
    ({ item, owner }) =>
      !item.deferred &&
      item.status !== "UNREVIEWED" &&
      (!item.target || (!!owner && (!!item.receivedAt || !!item.question?.delivered))),
  );
  const revision = JSON.stringify(
    items.map((item) => [item.interjectionId, item.receivedAt, item.question?.delivered, item.status, item.deferred]),
  );
  const running = useRef<Animation[]>([]);
  useLayoutEffect(
    () => () => {
      running.current.forEach((animation) => animation.cancel());
      running.current = [];
    },
    [revision, covered],
  );
  const shrink = (manual: boolean) => {
    const thread = stream.current;
    if (!thread || running.current.length) return;
    const nodes = Array.from(thread.querySelectorAll<HTMLElement>(".exchange"));
    const cards = Array.from(thread.querySelectorAll<HTMLElement>("[data-job]"));
    const entries = (manual ? targets : automatic).map(({ item, owner }) => ({
      id: item.interjectionId,
      node: nodes.find((node) => node.dataset.supplement === item.interjectionId),
      entrance: cards.find((card) => card.dataset.job === owner),
    }));
    const animate =
      typeof thread.animate === "function" &&
      typeof window.matchMedia === "function" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const complete = () => {
      if (stream.current !== thread || !thread.isConnected) return;
      const area = thread.getBoundingClientRect();
      const atBottom = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 6;
      const anchor = Array.from(thread.querySelectorAll<HTMLElement>(".thread > :not(.exchange)")).find(
        (node) => node.getBoundingClientRect().bottom > area.top,
      );
      const top = anchor?.getBoundingClientRect().top;
      foldTimes.current.delete(scope);
      flushSync(() => setFolded((old) => new Set([...old, ...entries.map((entry) => entry.id)])));
      if (!atBottom && anchor?.isConnected && top !== undefined) thread.scrollBy(0, anchor.getBoundingClientRect().top - top);
      const shared = thread.querySelector<HTMLElement>(".flow-notes");
      const destinations = entries.map((entry) => entry.entrance ?? shared);
      if (animate)
        new Set(destinations).forEach((element) =>
          element?.animate([{ boxShadow: "0 0 0 2px var(--green)" }, { boxShadow: "0 0 0 0 transparent" }], { duration: 450 }),
        );
      if (manual) {
        const button = destinations.at(-1)?.querySelector<HTMLButtonElement>(".discussion-toggle");
        button?.focus({ preventScroll: true });
        if (button && typeof button.scrollIntoView === "function") button.scrollIntoView({ block: "nearest" });
      }
    };
    if (!animate) {
      complete();
      return;
    }
    const area = thread.getBoundingClientRect();
    const animations = entries.flatMap(({ node, entrance }) => (node ? [motionTarget(node, entrance, area)] : []));
    running.current = animations;
    void Promise.all(animations.map((animation) => animation.finished)).then(
      () => {
        if (running.current !== animations) return;
        running.current = [];
        complete();
      },
      () => {
        animations.forEach((animation) => animation.cancel());
      },
    );
  };
  const fold = useRef(shrink);
  useLayoutEffect(() => {
    fold.current = shrink;
  });
  useEffect(() => {
    if (!automatic.length || covered) return;
    const timers = foldTimes.current;
    const prior = timers.get(scope);
    const state = prior?.revision === revision ? prior : { remaining: 6000, revision };
    timers.set(scope, state);
    let now = performance.now();
    const timer = setInterval(() => {
      const elapsed = performance.now() - now;
      now += elapsed;
      if (!stream.current || reading(stream.current) || elapsed > 1000) return;
      state.remaining -= elapsed;
      if (state.remaining <= 0) {
        clearInterval(timer);
        fold.current(false);
      }
    }, 200);
    return () => clearInterval(timer);
  }, [foldTimes, scope, revision, automatic.length, covered, stream]);
  return (
    <button
      className="fold-now"
      type="button"
      onClick={() => shrink(true)}
      title={t("desk.foldHint")}
      aria-label={t("desk.fold")}
    >
      <ArrowBendUpLeftIcon />
      {automatic.length === items.length && <span className="fold-later">{t("desk.foldLater")}</span>}
      <span>{t("desk.foldNow")}</span>
    </button>
  );
}

export function Exchange({ note, batch }: { note: Supplement; batch: Supplement[] }) {
  const { target } = note;
  const { current, scoped } = useDesk();
  const name = target && scoped?.task.assignments.find((work) => work.partnerId === target.partnerId)?.name;
  return (
    <div className="exchange" data-supplement={note.interjectionId}>
      {note.question && target ? (
        <>
          <div className="incoming">
            <Face id={target.partnerId} />
            <div className="stack">
              <div className="byline">
                <b>{note.question.name}</b>
                <small>{t("desk.answered")}</small>
              </div>
              <div className="bubble">{note.question.prompt}<CardTime at={note.acceptedAt} /></div>
            </div>
          </div>
          <Mine at={note.acceptedAt} requirements={note.requirements} note={t("desk.replyTo", { name: note.question.name })}>{note.text}</Mine>
        </>
      ) : (
        <>
          <Mine at={note.acceptedAt} requirements={note.requirements} note={t("desk.noteFor", { name: name ?? current?.title ?? t("desk.currentGoal") })}>
            {note.text}
            <SentFiles files={note.files} />
          </Mine>
          <JoiTurn>
            <div className="bubble delivery">
              {acknowledged(note)}
              <DeliveryReceipt item={note} />
              {target && !!note.files?.length && <small>{t("desk.fileReview")}</small>}
              <CardTime at={note.receivedAt ?? note.acceptedAt} />
            </div>
          </JoiTurn>
        </>
      )}
      {note === batch.at(-1) && <FoldControl items={batch} />}
    </div>
  );
}
