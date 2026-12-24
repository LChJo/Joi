import {
  CaretRightIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  ClockCounterClockwiseIcon,
  QuestionIcon,
  StopCircleIcon,
  UsersThreeIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import type { CSSProperties, ReactNode } from "react";
import { starterRoleFor, type StarterRole } from "../shared/starter-scenes";
import { t } from "./i18n";
import type { ChatStatus } from "./desktop-tasks";

export function JoiArt({ size, mood = "idle" }: { size: number; mood?: string }) {
  const tiny = size < 29;
  return (
    <svg className={"joi-art " + mood} viewBox="0 0 120 110" width={size} height={size} aria-hidden focusable="false">
      <path fill="#103c34" d="M18 65C18 34 38 18 73 16Q108 17 109 55C113 90 94 105 62 105C29 105 18 89 18 65Z" />
      <path fill="#d99937" d="M14 63L34 56C24 85 32 94 43 86L38 98H15Z" />
      <path
        fill="#f7ca7e"
        d="M96 94C111 90 119 82 116 65C111 25 90 4 61 4C32 4 15 27 5 56C-4 85 14 105 30 104C49 104 51 84 41 84C42 90 29 99 21 93C13 87 16 70 31 65C65 55 82 42 88 28C89 39 99 51 106 59Q108 80 96 94Z"
      />
      <path
        fill="#103c34"
        d="M42 16C40 27 42 28 50 30C51 31 50 31 48 31.5C40 33 38 36 34 44C33.5 45 32.6 45 33 43C34.5 34 33 33 25 32C23 31.8 23 30.8 25 30.5C34 28 35 26 41 16Q42 14 42 16Z"
      />
      <g className="joi-gaze" fill="#fff9e9">
        {["translate(60 67) rotate(12)", "translate(89 64) rotate(12)"].map((transform) => (
          <g key={transform} transform={transform}>
            <rect className="open-eye" x={tiny ? -5.6 : -4.3} y="-12.5" rx="5.6" width={tiny ? 11.2 : 8.6} height="25" />
            <path className="smile-eye" fill="none" stroke="#fff9e9" strokeWidth="5" strokeLinecap="round" d="M-6 2Q0 -8 6 2" />
            <rect className="rest-eye" x="-7" y="-2" rx="2" width="14" height="4" />
          </g>
        ))}
      </g>
      {!tiny && <circle cx="98" cy="72" r="1.6" fill="#ffca76" />}
    </svg>
  );
}

// Keep custom portraits stable when the starter catalog grows.
const customFaces = ["lime", "tangerine", "rose", "violet", "mint", "blue", "note", "action", "route", "budget"] as const satisfies readonly StarterRole[];

export function Face({ id, size = 34, state = "idle" }: { id: string; size?: number; state?: string }) {
  const hash = Array.from(id).reduce((total, letter) => (total * 31 + letter.charCodeAt(0)) >>> 0, 0);
  const shape = starterRoleFor(id) ?? customFaces[hash % customFaces.length] ?? "lime";
  return (
    <span className={["face", shape, state].join(" ")} style={{ "--size": String(size) + "px" } as CSSProperties} aria-hidden>
      <i className="shape" />
      <i className="eyes" />
      <i className="prop" />
    </span>
  );
}

export function GroupFace({ ids, size = 42, working = false }: { ids: string[]; size?: number; working?: boolean }) {
  const list = ids.slice(0, 3);
  const unit = Math.round(size * (list.length === 1 ? 0.8 : list.length === 2 ? 0.66 : 0.57));
  return (
    <span
      className={"cluster count" + String(list.length)}
      data-working={working || undefined}
      style={{ "--side": String(size) + "px" } as CSSProperties}
      aria-hidden
    >
      {list.length ? list.map((id) => <Face id={id} size={unit} key={id} />) : <UsersThreeIcon />}
      {list.length === 1 && (
        <i>
          <UsersThreeIcon />
        </i>
      )}
    </span>
  );
}

export function Team({ ids, size = 26 }: { ids: string[]; size?: number }) {
  return (
    <span className="team-faces" aria-hidden>
      {ids.slice(0, 3).map((id) => (
        <Face id={id} key={id} size={size} />
      ))}
    </span>
  );
}

export function Badge({ state }: { state: ChatStatus }) {
  const Icon = {
    wait: QuestionIcon,
    done: CheckCircleIcon,
    running: CircleNotchIcon,
    preparing: ClockCounterClockwiseIcon,
    queued: ClockCounterClockwiseIcon,
    failed: WarningCircleIcon,
    unknown: QuestionIcon,
    gaps: WarningCircleIcon,
    stopped: StopCircleIcon,
    paused: StopCircleIcon,
  }[state];
  return (
    <span className={"status " + state}>
      <Icon aria-hidden />
      {t(`desk.${state}`)}
    </span>
  );
}

export function Blank({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="blank">
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {children}
    </div>
  );
}

export function Row({
  icon,
  title,
  hint,
  onClick,
  end,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  onClick: () => void;
  end?: ReactNode;
}) {
  return (
    <button type="button" className="row" onClick={onClick}>
      {icon}
      <span className="grow">
        <strong>{title}</strong>
        {hint && <small>{hint}</small>}
      </span>
      {end ?? <CaretRightIcon aria-hidden />}
    </button>
  );
}

export function Wordmark() {
  return (
    <svg role="img" aria-label="Joi" className="signature" width="62" height="39" viewBox="0 0 76 48">
      <g fill="none" stroke="#000" strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M25 17c-1 6-2 13-4 19-2 6-5 8-9 7-3-1-5-3-5-5" />
        <path d="M45 17c-6-2-12 3-13 10-1 7 2 11 7 10 6-1 11-7 11-13 0-4-2-7-5-7Z" />
        <path d="m64 18-3 13c-1 5 1 7 5 4" />
      </g>
      <g fill="#000">
        <ellipse cx="27" cy="8" rx="2.8" ry="2.5" transform="rotate(-15 27 8)" />
        <ellipse cx="66" cy="8" rx="2.8" ry="2.5" transform="rotate(-15 66 8)" />
      </g>
    </svg>
  );
}
