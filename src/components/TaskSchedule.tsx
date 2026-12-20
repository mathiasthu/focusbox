import { useId, useState } from "react";
import { clockLabel, type ListTask } from "../lib/todoistTasks";
import { parseClock, readSchedule, scheduleChange } from "../lib/taskSchedule";
import { Calendar, Clock, displayDay, SchedulePicker } from "./SchedulePicker";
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

  function update(date: string, clock: string) {
    setDay(date);
    setTime(clock);
    const result = scheduleChange(initial, date, clock);
    const message = result.valid ? "" : !date.trim() ? "Choose a date for this time." :
      recurring && date.length > 190 ? "Shorten the repeat rule." : "Enter a valid time, like 14:30.";
    setError(message);
    onChange(message ? undefined : result.dueString, !message);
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
        <SchedulePicker id={id} label="Date" value={day ? displayDay(day) : "Add date"}>
          {close => <Calendar value={day} choose={date => { update(date, date ? time : ""); close(); }} />}
        </SchedulePicker>
      )}
      {recurring && (
        <p className="task-schedule__note">{rawRule ? "Edit the full repeat rule above, including time." : "Repeating task"}</p>
      )}
      <label className="task-schedule__label" htmlFor={id + "-time"}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        Time
      </label>
      <SchedulePicker id={id + "-time"} label="Time" value={time ? (parseClock(time) ? clockLabel(time) : "Edit time") : "Add time"} disabled={rawRule}>
        {close => <Clock value={time} edit={clock => update(day, clock)} choose={clock => { update(day, clock); close(); }} />}
      </SchedulePicker>
      {error && <p className="task-schedule__error" id={id + "-error"} role="alert">{error}</p>}
    </div>
  );
}
