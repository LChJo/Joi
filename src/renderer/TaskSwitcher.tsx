import { CaretDownIcon, CheckIcon, DotsSixVerticalIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { taskOrderKey, type DeskTask } from "./desktop-tasks";
import { t } from "./i18n";
import { MailTaskIcon } from "./ChatMail";
import { useDesk } from "./useDesktopChat";

interface PickerProps {
  ids: string[];
  searchable: boolean;
  choose: (task: DeskTask) => void;
}

export function TaskSwitcher({ ids, searchable, choose }: PickerProps) {
  const { available, current, sortable } = useDesk();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapper = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const term = searchable ? query.trim().toLocaleLowerCase() : "";
  const items = open ? (term ? available.filter(item => item.title.toLocaleLowerCase().includes(term)) : available) : [];
  const visible = term ? items.map(taskOrderKey) : ids;
  useLayoutEffect(() => {
    if (!open) return;
    const selected = list.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.current?.querySelector("button");
    (search.current ?? selected)?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: "nearest" });
    function dismiss(event: Event) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, [open]);
  function select(task: DeskTask) {
    setOpen(false);
    choose(task);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!open || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      toggle.current?.focus();
      return;
    }
    if (!list.current) return;
    const fromSearch = event.target === search.current;
    if (fromSearch && event.key === "Enter") {
      event.preventDefault();
      if (items[0]) select(items[0]);
      return;
    }
    const options = Array.from(list.current.querySelectorAll("button"));
    const index = options.findIndex(option => option === event.target);
    let next: number;
    if (event.key === "ArrowDown") next = Math.min(index + 1, options.length - 1);
    else if (event.key === "ArrowUp") next = index < 0 ? options.length - 1 : index - 1;
    else if (!fromSearch && event.key === "Home") next = 0;
    else if (!fromSearch && event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault();
    if (next < 0) search.current?.focus();
    else options[next]?.focus();
  }
  return (
    <div className="task-switcher" ref={wrapper} onKeyDown={navigate}>
      <button type="button" className="switch-task" ref={toggle} title={t("desk.switchTask")}
        aria-label={t("desk.switchTask")} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { setQuery(""); setOpen(!open); }}>
        <CaretDownIcon aria-hidden />
      </button>
      {open && <div className="task-popover">
        {searchable && <label className="task-filter">
          <MagnifyingGlassIcon aria-hidden />
          <input type="search" ref={search} value={query} placeholder={t("desk.searchTasks")} aria-label={t("desk.searchTasks")}
            aria-controls={id} onChange={event => setQuery(event.target.value)} />
        </label>}
        <div id={id} className="task-options" ref={list} role="listbox" aria-label={t("desk.taskTabs")}>
          {items.map(item => (
            <button type="button" key={item.key} role="option" aria-selected={item === current}
              tabIndex={item === current || (!current && item === items[0]) ? 0 : -1}
              onClick={() => select(item)}
              {...sortable(item.group.workbenchId, taskOrderKey(item), ids, visible)}>
              <span className={"flow-dot " + item.state} />
              <DotsSixVerticalIcon aria-hidden className="order-grip" />
              <span className="option-title" title={item.title}>{item.mail && <MailTaskIcon />}<span>{item.title}</span></span>
              <small>{t(`desk.${item.state}`)}</small>
              {item === current && <CheckIcon aria-hidden weight="bold" />}
            </button>
          ))}
        </div>
        {!items.length && <p role="status">{t("desk.noMatchingTasks")}</p>}
      </div>}
    </div>
  );
}
