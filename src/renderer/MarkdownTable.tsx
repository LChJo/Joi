import { ArrowsOutSimpleIcon, CaretLeftIcon, CaretRightIcon, ListBulletsIcon, TableIcon, XIcon } from "@phosphor-icons/react";
import { Children, Fragment, isValidElement, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "./i18n";
import "./markdown-table.css";

interface Contents { children?: ReactNode }

function parts(nodes: ReactNode) {
  return Children.toArray(nodes).filter(node => isValidElement<Contents>(node));
}

function plainText(nodes: ReactNode): string {
  return Children.toArray(nodes).map(node =>
    isValidElement<Contents>(node) ? plainText(node.props.children) : typeof node === "string" ? node : ""
  ).join("").trim();
}

// Keep the parser's sanitized inline nodes, including links, when switching formats.
function tableData(children: ReactNode) {
  const sections = parts(children);
  const head = sections.find(section => section.type === "thead");
  const body = sections.find(section => section.type === "tbody");
  const headers = parts(parts(head?.props.children)[0]?.props.children).map(cell => plainText(cell.props.children));
  const rows = parts(body?.props.children);
  return { headers, rows };
}

function TableRows({ headers, rows }: ReturnType<typeof tableData>) {
  return <ol className="md-table-rows">
    {rows.map((row, index) => {
      const cells = parts(row.props.children);
      const titles = cells.map(cell => plainText(cell.props.children));
      const first = titles[0] ?? "";
      const title = /^\d+[.)]?$/u.test(first) && titles[1] ? titles[1] : titles.find(Boolean);
      return <li key={index}>
        <details>
          <summary>
            <span className="md-table-index">{index + 1}</span>
            <span>{title ?? t("desk.tableRow", { n: index + 1 })}</span>
            <CaretRightIcon aria-hidden="true" />
          </summary>
          <dl>{cells.map((cell, col) => <Fragment key={col}>
            <dt>{headers[col]?.length ? headers[col] : t("desk.tableField", { n: col + 1 })}</dt>
            <dd>{cell.props.children}</dd>
          </Fragment>)}</dl>
        </details>
      </li>;
    })}
  </ol>;
}

interface TableProps extends Contents {
  label: string;
  data: ReturnType<typeof tableData>;
}

interface TablePosition {
  row: number;
  end: boolean;
  left: number;
}

function readingPosition(box: HTMLDivElement | null): TablePosition {
  const list = box?.nextElementSibling;
  if (box?.hidden && list) {
    const open = list.querySelector("details[open]")?.parentElement;
    return { row: Math.max(0, Array.from(list.children).findIndex(item => item === open)), end: false, left: 0 };
  }
  const table = box?.querySelector("table");
  const rows = table?.tBodies[0]?.rows;
  if (!box || !table || !rows) return { row: 0, end: false, left: 0 };
  const top = box.getBoundingClientRect().top + (table.tHead?.offsetHeight ?? 0);
  const row = Array.from(rows).findIndex(item => item.getBoundingClientRect().bottom > top);
  return { row, end: box.scrollTop > 0 && Math.ceil(box.scrollTop) + box.clientHeight >= box.scrollHeight, left: box.scrollLeft };
}

function restorePosition(box: HTMLDivElement | null, position: TablePosition) {
  const table = box?.querySelector("table");
  const row = table?.tBodies[0]?.rows[position.row];
  if (!box || !table || !row) return;
  box.scrollTop = position.end ? box.scrollHeight : row.getBoundingClientRect().top - table.getBoundingClientRect().top - (table.tHead?.offsetHeight ?? 0);
  box.scrollLeft = position.left;
}

function TableView({ children, label, data, onClose }: TableProps & { onClose?: () => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [byRow, setByRow] = useState(false);
  const [expanded, setExpanded] = useState<TablePosition>();
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);
  const [tall, setTall] = useState(false);
  const [pinned, setPinned] = useState(false);
  const wide = left || right;
  const overflow = wide || tall;
  const view = t(byRow ? "desk.tableGrid" : "desk.tableRows");
  function measureSides(box: HTMLDivElement) {
    if (!box.clientWidth) return;
    setLeft(box.scrollLeft > 0);
    setRight(Math.ceil(box.scrollLeft) + box.clientWidth < box.scrollWidth);
  }
  useLayoutEffect(() => {
    const box = viewport.current;
    const table = box?.querySelector("table");
    if (!box || !table || byRow) return;
    const measure = () => {
      if (!box.clientWidth) return;
      measureSides(box);
      setTall(box.scrollHeight > box.clientHeight);
      const leading = table.rows[0]?.cells[0]?.offsetWidth ?? 0;
      setPinned(leading > 0 && leading < box.clientWidth / 3);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(table);
    return () => observer.disconnect();
  }, [children, byRow]);
  const move = (direction: number) => {
    const box = viewport.current;
    if (!box) return;
    const frozen = pinned ? box.querySelector("th")?.offsetWidth ?? 0 : 0;
    box.scrollLeft += direction * Math.floor((box.clientWidth - frozen) * 0.85);
  };
  return <>
    {(onClose !== undefined || overflow || byRow || expanded !== undefined) && <div className="md-table-toolbar">
      <span>{label}</span>
      {wide && !byRow && <div className="md-table-paging">
        <button type="button" disabled={!left} onClick={() => move(-1)} aria-label={t("desk.tableLeft")} title={t("desk.tableLeft")}><CaretLeftIcon /></button>
        <button type="button" disabled={!right} onClick={() => move(1)} aria-label={t("desk.tableRight")} title={t("desk.tableRight")}><CaretRightIcon /></button>
      </div>}
      {onClose ? <button type="button" onClick={onClose} aria-label={t("desk.close")} title={t("desk.close")}><XIcon /></button>
        : <>
          {data.rows.length > 0 && <button type="button" onClick={() => setByRow(value => !value)} aria-label={view} title={view}>
            {byRow ? <TableIcon /> : <ListBulletsIcon />}<span>{view}</span>
          </button>}
          <button type="button" onClick={() => setExpanded(readingPosition(viewport.current))} aria-label={t("desk.tableExpand")}
            aria-haspopup="dialog" title={t("desk.tableExpand")}><ArrowsOutSimpleIcon /></button>
        </>}
    </div>}
    <div className="md-table-scroll" hidden={byRow} ref={viewport} data-pinned={wide && pinned || undefined}
      role={overflow ? "region" : undefined} aria-label={overflow ? label : undefined}
      onScroll={event => measureSides(event.currentTarget)}
      tabIndex={overflow ? 0 : undefined} title={wide ? t("desk.tableScroll") : undefined}>
      <table>{children}</table>
    </div>
    {byRow && <TableRows {...data} />}
    {expanded && <EnlargedTable label={label} data={data} position={expanded} onClose={() => setExpanded(undefined)}>{children}</EnlargedTable>}
  </>;
}

function EnlargedTable({ position, ...props }: TableProps & { position: TablePosition; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    restorePosition(element.querySelector(".md-table-scroll"), position);
    return () => {
      if (typeof element.close === "function") element.close();
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [position]);
  return <dialog ref={dialog} aria-label={props.label} className="md-table-dialog"
    onCancel={event => { event.preventDefault(); props.onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) props.onClose(); }}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    }}>
    <TableView {...props} />
  </dialog>;
}

export function MarkdownTable({ children }: Contents) {
  const data = useMemo(() => tableData(children), [children]);
  const label = t("desk.tableSize", { rows: data.rows.length, columns: data.headers.length });
  return <div className="md-table-block">
    <TableView label={label} data={data}>{children}</TableView>
  </div>;
}
