import type { ListTask } from "../lib/todoistTasks";

/** Keep the order the user saw, including topic groups. A completed child or a
 * task that became blocked while reading is no longer a navigation target. */
export function dayTaskOrder(order: string[], current: string, tasks: ListTask[], blocked: string[]) {
  const available = new Set(tasks.map(t => t.id));
  for (const id of blocked) available.delete(id);
  return order.filter(id => id === current || available.has(id));
}

/** Only paired bold markers have meaning here. Editing always uses the original text. */
export function DayText({ text }: { text: string }) {
  return <>{text.split(/\*\*([^*\n]+)\*\*/g).map((part, index) =>
    index % 2 ? <strong key={index}>{part}</strong> : part)}</>;
}

const dots = ["purple", "blue", "green", "gold"];

export function ProjectDot({ id }: { id: string }) {
  let index = 0;
  for (const c of id) index = (index * 31 + c.charCodeAt(0)) % dots.length;
  return <i className="day-project-dot" aria-hidden="true" style={{ background: "var(--day-" + dots[index] + ")" }} />;
}
