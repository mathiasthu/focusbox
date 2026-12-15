// Checklist items that remember the Todoist subtask they stand for.
//
// `todoistId` is a plain node attribute: it is saved in the notes JSON, travels through sync
// with the rest of the document, and is written to the HTML as data-todoist-id, so a
// copy-paste inside the editor keeps it. It is not carried to a new line made by pressing
// Enter at the end of a step (keepOnSplit: false), which would otherwise claim the same
// Todoist task.
import TaskItem from "@tiptap/extension-task-item";

export const StepTaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      todoistId: {
        default: null,
        keepOnSplit: false,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-todoist-id") || null,
        renderHTML: (attrs: Record<string, unknown>) =>
          typeof attrs.todoistId === "string" && attrs.todoistId ? { "data-todoist-id": attrs.todoistId } : {},
      },
    };
  },
});
