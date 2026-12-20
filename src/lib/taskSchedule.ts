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
