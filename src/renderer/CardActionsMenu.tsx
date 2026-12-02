import { DotsThreeIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";

export function CardActionsMenu({ label, disabled, items }: {
  label: string;
  disabled: boolean;
  items: { label: string; disabled?: boolean; danger?: boolean; run: () => void }[];
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }, [open]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  return <div className="model-source-menu" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={(event) => {
      if (!open) {
        if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); }
        return;
      }
      if (event.key === "Escape") { event.preventDefault(); close(); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const options = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const current = options.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      event.preventDefault();
      options[next]?.focus();
    }}>
    <button className="icon-button model-source-more" type="button" aria-label={t("home.moreActionsForValue", { p0: label })}
      aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((current) => !current)} ref={trigger}>
      <DotsThreeIcon aria-hidden weight="bold" />
    </button>
    {open ? <div className="joi-goal-menu-list" role="menu" aria-label={t("home.valueActions", { p0: label })} ref={menu}>
      {items.map((item) => <button className={item.danger ? "danger" : undefined} disabled={item.disabled} key={item.label}
        onClick={() => { close(); item.run(); }} role="menuitem" type="button">{item.label}</button>)}
    </div> : null}
  </div>;
}

