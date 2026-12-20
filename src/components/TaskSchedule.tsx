import { useId, useState } from "react";
import { dayKey, type ListTask } from "../lib/todoistTasks";
import { readSchedule, scheduleChange } from "../lib/taskSchedule";
import "./TaskSchedule.css";

interface Props {
  task: ListTask;
  onChange: (dueString: string | undefined, valid: boolean) => void;
}

export default function TaskSchedule({ task, onChange }: Props) {
  const id = useId();
  const [initial] = useState(() => readSchedule(task.due));
  const [day, setDay] = useState(initial.day);
  const [time, setTime] = useState(initial.time);
  const [error, setError] = useState("");
  const { recurring, rawRule } = initial;

  function update(date: string, clock: string, incomplete = false) {
    setDay(date);
    setTime(clock);
    const result = scheduleChange(initial, date, clock);
    const message = incomplete ? "Enter a full date." :
      result.valid ? "" : !date.trim() ? "Choose a date for this time." :
      recurring && date.length > 190 ? "Shorten the repeat rule." : "Enter a valid time, like 14:30.";
    setError(message);
    onChange(message ? undefined : result.dueString, !message);
  }

  function pick(offset: number) {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    update(dayKey(date), time);
  }

  return (
    <div className="task-schedule">
      <label className="task-schedule__label" htmlFor={id}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M7 3v4M17 3v4M3 10h18" />
        </svg>
        Date
      </label>
      {recurring ? (
        <input id={id} type="text" value={day} placeholder="Repeat rule" maxLength={200}
          onChange={e => update(e.target.value, time)} />
      ) : (
        <input id={id} type="date" value={day} max="9999-12-31"
          onChange={e => update(e.target.value, time, e.target.validity.badInput)} />
      )}
      {recurring ? (
        <p className="task-schedule__note">{rawRule ? "Edit the full repeat rule above, including time." : "Repeating task"}</p>
      ) : (
        <div className="task-schedule__shortcuts">
          <button type="button" onClick={() => pick(0)}>Today</button>
          <button type="button" onClick={() => pick(1)}>Tomorrow</button>
          <button type="button" aria-label="Clear date and time" disabled={!day && !time} onClick={() => update("", "")}>Clear</button>
        </div>
      )}
      <label className="task-schedule__label" htmlFor={id + "-time"}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        Time
      </label>
      <input id={id + "-time"} type="text" placeholder="HH:mm" maxLength={5} value={time}
        disabled={rawRule} aria-describedby={error ? id + "-error" : undefined}
        onChange={e => update(day, e.target.value)}
        onBlur={() => setTime(time.replace(/^(\d):/, "0$1:"))} />
      {error && <p className="task-schedule__error" id={id + "-error"} role="alert">{error}</p>}
    </div>
  );
}
