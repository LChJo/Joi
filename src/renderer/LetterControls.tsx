import { SafeMarkdown } from "./SafeMarkdown";
import { CaretDownIcon, CheckIcon, CopyIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LetterAddress, LetterRecipient } from "../shared/letters";
import { GroupFace, JoiArt } from "./ChatIdentity";
import { currentLocale, t } from "./i18n";
import { addressId } from "./letter-client";

export function CopyText({ value }: { value: string }) {
  const [notice, set] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => set(""), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      set(t("letters.copied"));
    } catch {
      set(t("letters.manualCopy"));
    }
  }
  return (
    <button type="button" className="text-action" onClick={() => void copy()}>
      <CopyIcon />
      {notice || t("letters.copy")}
    </button>
  );
}
export function LetterModal({
  name,
  onClose,
  children,
  mobile = false,
}: {
  name: string;
  onClose: () => void;
  children: ReactNode;
  mobile?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    return () => {
      if (typeof dialog.close === "function") dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      id={mobile ? "mobile-list" : "sheet"}
      aria-label={name}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const box = e.currentTarget.getBoundingClientRect();
          if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) onClose();
        }
      }}
    >
      {!mobile && (
        <header>
          <h2>{name}</h2>
          <button type="button" className="icon" aria-label={t("letters.close")} onClick={onClose}>
            <XIcon />
          </button>
        </header>
      )}
      {children}
    </dialog>
  );
}
export function LetterFace({
  to,
  addresses,
  size = 34,
}: {
  to: LetterRecipient;
  addresses: LetterAddress[];
  size?: number;
}) {
  if (to.kind === "joi") return <JoiArt size={size} />;
  const match = addresses.find((a) => addressId(a) === to.id);
  return (
    <GroupFace
      ids={match?.avatars?.length ? match.avatars.map((role) => "scenario_starter_" + role) : [to.id]}
      size={size}
    />
  );
}
export function RecipientChooser({
  to,
  addresses,
  onPick,
  onClose,
}: {
  to: LetterRecipient;
  addresses: LetterAddress[];
  onPick: (a: LetterAddress) => void;
  onClose: () => void;
}) {
  const [term, set] = useState("");
  const choices = addresses.filter((a) => a.name.toLowerCase().includes(term.trim().toLowerCase()));
  return (
    <LetterModal name={t("letters.choose")} onClose={onClose}>
      <label className="find">
        <MagnifyingGlassIcon />
        <input
          aria-label={t("letters.search")}
          placeholder={t("letters.search")}
          value={term}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <div id="matches">
        {choices.map((a) => (
          <button
            type="button"
            className="recipient"
            key={addressId(a)}
            aria-pressed={addressId(to) === addressId(a)}
            onClick={() => onPick(a)}
          >
            <LetterFace to={a} addresses={addresses} />
            <span className="grow">{a.name}</span>
            {addressId(to) === addressId(a) && <CheckIcon />}
          </button>
        ))}
        {!choices.length && <p>{t("letters.noGroups")}</p>}
      </div>
    </LetterModal>
  );
}

export function DeliveryTime({ value }: { value: string }) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const locale = currentLocale();
  const label =
    date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false })
      : date.toLocaleDateString(locale, { month: "numeric", day: "numeric" });
  return (
    <time dateTime={value} title={date.toLocaleString(locale)}>
      {label}
    </time>
  );
}
export function OriginalLetter({ body }: { body: string }) {
  return (
    <details>
      <summary>
        {t("letters.original")}
        <CaretDownIcon />
      </summary>
      <div className="mail-markdown"><SafeMarkdown>{body}</SafeMarkdown></div>
    </details>
  );
}
