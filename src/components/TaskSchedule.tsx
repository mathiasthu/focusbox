import { useId, useState } from "react";
import { clockLabel, type ListTask } from "../lib/todoistTasks";
import { parseClock, readSchedule, scheduleChange } from "../lib/taskSchedule";
import { Calendar, Clock, displayDay, SchedulePicker } from "./SchedulePicker";
import "./TaskSchedule.css";
import { CalendarIcon, ClockIcon } from "./icons";

interface Props {
  task: ListTask;
  compact?: boolean;
  onChange: (dueString: string | undefined, valid: boolean) => void;
}

export default function TaskSchedule({ task, onChange, compact }: Props) {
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

  const timeLabel = time ? (parseClock(time) ? clockLabel(time) : "Edit time") : "Add time";
  const dateLabel = day && !recurring ? displayDay(day) : "Add date";
  const shortDate = day && !recurring && new Date(day + "T12:00:00").getFullYear() === new Date().getFullYear()
    ? new Date(day + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
    : dateLabel;

  return (
    <div className="task-schedule">
      <label className="task-schedule__label" htmlFor={id}>
        <CalendarIcon size={16} />
        Date
      </label>
      {recurring ? (
        <input id={id} type="text" value={day} placeholder="Repeat rule" maxLength={200}
          onChange={e => update(e.target.value, time)} />
      ) : (
        <SchedulePicker id={id} label="Date" value={dateLabel}
          triggerClass={compact ? "dropdown__btn" : undefined}
          trigger={compact ? <><CalendarIcon size={15} />{shortDate}</> : undefined}>
          {close => <Calendar value={day} choose={date => { update(date, date ? time : ""); close(); }} />}
        </SchedulePicker>
      )}
      {recurring && (
        <p className="task-schedule__note">{rawRule ? "Edit the full repeat rule above, including time." : "Repeating task"}</p>
      )}
      <label className="task-schedule__label" htmlFor={id + "-time"}>
        <ClockIcon size={16} />
        Time
      </label>
      <SchedulePicker id={id + "-time"} label="Time" value={timeLabel} disabled={rawRule}
        triggerClass={compact ? "dropdown__btn" : undefined}
        trigger={compact ? <><ClockIcon size={15} />{timeLabel}</> : undefined}>
        {close => <Clock value={time} edit={clock => update(day, clock)} choose={clock => { update(day, clock); close(); }} />}
      </SchedulePicker>
      {error && <p className="task-schedule__error" id={id + "-error"} role="alert">{error}</p>}
    </div>
  );
}
