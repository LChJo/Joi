function two(value: number) {
  return String(value).padStart(2, "0");
}

export function CardTime({ at }: { at: string | undefined }) {
  if (!at) return null;
  const event = new Date(at);
  if (!Number.isFinite(event.getTime())) return null;

  const today = new Date();
  const year = event.getFullYear();
  const day = two(event.getMonth() + 1) + "-" + two(event.getDate());
  const clock = two(event.getHours()) + ":" + two(event.getMinutes());
  const fullDate = String(year) + "-" + day;
  const date = year !== today.getFullYear() ? fullDate : event.toDateString() === today.toDateString() ? "" : day;
  const title = fullDate + " " + clock + ":" + two(event.getSeconds());
  return (
    <time className="card-time" dateTime={at} title={title}>
      {date && date + " "}{clock}
    </time>
  );
}
