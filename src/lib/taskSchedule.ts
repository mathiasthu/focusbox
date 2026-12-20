import { dayKey, dueParts, type TaskDue } from "./todoistTasks";

export function readSchedule(due: TaskDue | null) {
  const parts = due && dueParts(due.date);
  const time = parts?.time ?? "";
  const recurring = !!due?.recurring;
  const rule = due?.string?.trim() || "";
  // Never substitute the next occurrence for a recurrence. Only split off a
  // recognisable trailing clock, keeping complex schedules in their original words.
  const simple = time && rule.match(/^(.+?)\s+(?:at\s+)?(?:\d{1,2}:\d{2}(?:\s*[ap]m)?|\d{1,2}\s*[ap]m)$/i);
  const rawRule = recurring && (!rule || (!!time && !simple) || /\b(starting|ending|until|from)\b/i.test(rule));
  const day = recurring ? (rawRule ? rule : simple?.[1] ?? rule) : parts?.day ?? "";
  return { day, time, recurring, rawRule };
}

export function scheduleChange(original: ReturnType<typeof readSchedule>, date: string, clock: string) {
  const day = date.trim();
  const time = clock.trim().replace(/^(\d):/, "0$1:");
  const invalid = { valid: false, dueString: undefined };
  if (day === original.day && time === original.time) return { valid: true, dueString: undefined };
  if (!day) return time && !original.rawRule ? invalid : { valid: true, dueString: "" };
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return invalid;
  if (!original.recurring) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || dayKey(new Date(day + "T12:00:00")) !== day) return invalid;
    if (time && dueParts(new Date(day + "T" + time).toISOString())?.time !== time) return invalid;
  }
  const dueString = !time || original.rawRule ? day : day + (original.recurring ? " at " : " ") + time;
  return dueString.length <= 200 ? { valid: true, dueString } : invalid;
}

/** Complete Monday to Sunday rows, using local noon even on clock-change days. */
export function monthGrid(day: string): string[] {
  const first = new Date(day.slice(0, 7) + "-01T12:00:00");
  const start = (first.getDay() + 6) % 7;
  const end = new Date(first);
  end.setMonth(first.getMonth() + 1, 0);
  return Array.from({ length: Math.ceil((start + end.getDate()) / 7) * 7 }, (_, i) => {
    const date = new Date(first);
    date.setDate(1 - start + i);
    return dayKey(date);
  });
}

export function parseClock(text: string): string | null {
  const match = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/i.exec(text.trim());
  if (!match) return null;
  const [, hours, minutes = "00", period] = match;
  let hour = Number(hours);
  if (period) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (period.toLowerCase() === "pm" ? 12 : 0);
  }
  return hour < 24 ? String(hour).padStart(2, "0") + ":" + minutes : null;
}
