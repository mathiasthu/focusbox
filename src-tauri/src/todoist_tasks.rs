//! The Tasks tab: list, add, edit, move and delete Todoist tasks.
//!
//! Same rules as today.rs: the webview never talks to Todoist, the token stays in the
//! Keychain (read through the `Todoist` state), ids and lengths are checked here, and error
//! codes are the short ones the frontend has text for ("offline", "rate_limited", "auth",
//! "bad_request", ...). Completing a task reuses `today_close_task`.
//!
//! Todoist priorities: the API's 4 is the app's P1 (urgent) and 1 is P4. This file passes
//! the API number through untouched; todoistTasks.ts shows the UI form.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::State;
use tauri_plugin_http::reqwest;

use crate::today::{get_paged, net_error, status_error, todoist_token, valid_id, valid_request_id, Today};
use crate::todoist::Todoist;

const TASKS_URL: &str = "https://api.todoist.com/api/v1/tasks";
const COMMENTS_URL: &str = "https://api.todoist.com/api/v1/comments";
const PROJECTS_URL: &str = "https://api.todoist.com/api/v1/projects";
const MAX_CONTENT_CHARS: usize = 500;
const MAX_DUE_CHARS: usize = 200;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DueOut {
    /// "2026-12-16", "2026-12-16T15:00:00" (floating, the user's local time) or
    /// "2026-12-16T14:00:00Z" (a fixed instant); the frontend reads all three.
    pub date: String,
    /// Todoist's own wording ("every day", "tomorrow 3pm"), when it sends one.
    pub string: Option<String>,
    pub recurring: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListTask {
    pub id: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub project_id: String,
    /// Todoist's number: 4 = P1 (urgent) ... 1 = P4.
    pub priority: u8,
    pub due: Option<DueOut>,
    pub parent_id: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOut {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskList {
    pub tasks: Vec<ListTask>,
    pub projects: Vec<ProjectOut>,
}

/// One task object from Todoist. None for a closed or deleted one, or one without an id.
pub fn parse_list_task(t: &Value) -> Option<ListTask> {
    if t.get("checked").and_then(Value::as_bool) == Some(true) || t.get("is_deleted").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let due = t.get("due").filter(|d| !d.is_null()).and_then(|d| {
        let date = d.get("date")?.as_str()?;
        if date.len() < 10 || date.len() > 40 {
            return None;
        }
        Some(DueOut {
            date: date.to_string(),
            string: d.get("string").and_then(Value::as_str).map(String::from),
            recurring: d.get("is_recurring").and_then(Value::as_bool).unwrap_or(false),
        })
    });
    Some(ListTask {
        id: t.get("id")?.as_str()?.to_string(),
        content: t.get("content")?.as_str()?.to_string(),
        description: t.get("description").and_then(Value::as_str).map(String::from),
        project_id: t.get("project_id").and_then(Value::as_str).unwrap_or("").to_string(),
        priority: t.get("priority").and_then(Value::as_u64).unwrap_or(1).clamp(1, 4) as u8,
        due,
        parent_id: t.get("parent_id").and_then(Value::as_str).map(String::from),
    })
}

/// Parse pages of results, dropping closed tasks and repeats (a task can move between
/// pages while they load).
pub fn parse_list(results: &[Value]) -> Vec<ListTask> {
    let mut seen = std::collections::HashSet::new();
    results.iter().filter_map(parse_list_task).filter(|t| seen.insert(t.id.clone())).collect()
}

pub fn parse_projects(results: &[Value]) -> Vec<ProjectOut> {
    results
        .iter()
        .filter(|p| p.get("is_archived").and_then(Value::as_bool) != Some(true))
        .filter_map(|p| Some(ProjectOut { id: p.get("id")?.as_str()?.to_string(), name: p.get("name")?.as_str()?.to_string() }))
        .collect()
}

/// Every open task, dated or not, plus the user's projects. The tab sorts them into its
/// views (Upcoming, No date, one project) itself.
#[tauri::command]
pub async fn todoist_tasks_list(td: State<'_, Arc<Todoist>>, t: State<'_, Arc<Today>>) -> Result<TaskList, String> {
    let token = todoist_token(td.inner()).await?;
    let client = t.http();
    let projects = get_paged(client, &token, PROJECTS_URL).await?;
    let tasks = get_paged(client, &token, TASKS_URL).await?;
    Ok(TaskList { tasks: parse_list(&tasks), projects: parse_projects(&projects) })
}

async fn send(
    client: &reqwest::Client,
    method: reqwest::Method,
    token: &str,
    url: &str,
    request_id: Option<&str>,
    body: Option<Value>,
) -> Result<Value, String> {
    let mut req = client.request(method, url).bearer_auth(token);
    if let Some(id) = request_id {
        req = req.header("X-Request-Id", id);
    }
    if let Some(b) = body {
        req = req.header("Content-Type", "application/json").body(b.to_string());
    }
    let r = req.send().await.map_err(net_error)?;
    if !r.status().is_success() {
        return Err(status_error(r.status().as_u16()));
    }
    let text = r.text().await.unwrap_or_default();
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

fn clean_text(s: &str, max: usize) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s.chars().count() <= max).then(|| s.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskComment {
    id: String,
    content: String,
    posted_at: String,
}

fn parse_comment(value: &Value) -> Option<TaskComment> {
    if value.get("is_deleted").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    Some(TaskComment {
        id: value.get("id")?.as_str()?.into(),
        content: value.get("content")?.as_str()?.into(),
        posted_at: value.get("posted_at")?.as_str()?.into(),
    })
}

fn parse_comments(results: &[Value]) -> Vec<TaskComment> {
    let mut seen = std::collections::HashSet::new();
    results.iter().filter_map(parse_comment).filter(|c| seen.insert(c.id.clone())).collect()
}

#[tauri::command]
pub async fn todoist_task_comments(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    id: String,
) -> Result<Vec<TaskComment>, String> {
    if !valid_id(&id) {
        return Err("bad_request".into());
    }
    let token = todoist_token(td.inner()).await?;
    let results = get_paged(t.http(), &token, &format!("{COMMENTS_URL}?task_id={id}")).await?;
    Ok(parse_comments(&results))
}

fn comment_body(id: &str, content: &str, request_id: &str) -> Result<Value, String> {
    if !valid_id(id) || !valid_request_id(request_id) {
        return Err("bad_request".into());
    }
    let content = clean_text(content, 1000).ok_or("bad_request")?;
    Ok(json!({ "task_id": id, "content": content }))
}

#[tauri::command]
pub async fn todoist_task_comment_add(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    id: String,
    content: String,
    request_id: String,
) -> Result<TaskComment, String> {
    let body = comment_body(&id, &content, &request_id)?;
    let token = todoist_token(td.inner()).await?;
    let reply = send(t.http(), reqwest::Method::POST, &token, COMMENTS_URL, Some(&request_id), Some(body)).await?;
    parse_comment(&reply).ok_or_else(|| "bad_response".into())
}

/// What the app needs back from a quick add: the new task's id (to set a picked project,
/// priority or date on it) and whether Todoist found a date in the words.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuickAdded {
    pub id: String,
    pub has_due: bool,
}

pub fn quick_added(v: &Value) -> QuickAdded {
    let id = match v.get("id") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    let has_due = v.get("due").is_some_and(|d| !d.is_null());
    QuickAdded { id, has_due }
}

/// Quick add: Todoist reads the natural language ("Call Sam tomorrow p1 #Luxvps").
#[tauri::command]
pub async fn todoist_task_quick_add(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    text: String,
    request_id: String,
) -> Result<QuickAdded, String> {
    let text = clean_text(&text, MAX_CONTENT_CHARS).ok_or("bad_request")?;
    if !valid_request_id(&request_id) {
        return Err("bad_request".into());
    }
    let token = todoist_token(td.inner()).await?;
    let url = format!("{TASKS_URL}/quick");
    send(t.http(), reqwest::Method::POST, &token, &url, Some(&request_id), Some(json!({ "text": text })))
        .await
        .map(|v| quick_added(&v))
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TaskPatch {
    pub content: Option<String>,
    pub description: Option<String>,
    /// Todoist's words ("tomorrow", "fri 3pm"). An empty string clears the date.
    pub due_string: Option<String>,
    /// Todoist's number: 4 = P1 ... 1 = P4.
    pub priority: Option<u8>,
    pub project_id: Option<String>,
}

/// The body for POST /tasks/{id}: only the fields being changed. None when nothing but the
/// project changes (that goes through /move). Err("bad_request") on a bad value.
pub fn update_body(p: &TaskPatch) -> Result<Option<Value>, String> {
    let mut m = Map::new();
    if let Some(c) = &p.content {
        m.insert("content".into(), json!(clean_text(c, MAX_CONTENT_CHARS).ok_or("bad_request")?));
    }
    if let Some(description) = &p.description {
        if description.chars().count() > 1000 {
            return Err("bad_request".into());
        }
        m.insert("description".into(), json!(description));
    }
    if let Some(d) = &p.due_string {
        let d = d.trim();
        if d.chars().count() > MAX_DUE_CHARS {
            return Err("bad_request".into());
        }
        // Todoist clears a date with "no date".
        m.insert("due_string".into(), json!(if d.is_empty() { "no date" } else { d }));
    }
    if let Some(n) = p.priority {
        if !(1..=4).contains(&n) {
            return Err("bad_request".into());
        }
        m.insert("priority".into(), json!(n));
    }
    if let Some(id) = &p.project_id {
        if !valid_id(id) {
            return Err("bad_request".into());
        }
    }
    Ok((!m.is_empty()).then(|| Value::Object(m)))
}

/// Edit a task: title, due, priority and/or project. Returns the task as Todoist now has
/// it (a task that came back closed or deleted is an error).
#[tauri::command]
pub async fn todoist_task_update(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    id: String,
    patch: TaskPatch,
    request_id: String,
) -> Result<ListTask, String> {
    if !valid_id(&id) || !valid_request_id(&request_id) {
        return Err("bad_request".into());
    }
    let body = update_body(&patch)?;
    if body.is_none() && patch.project_id.is_none() {
        return Err("bad_request".into());
    }
    let token = todoist_token(td.inner()).await?;
    let client = t.http();
    let mut last = Value::Null;
    if let Some(b) = body {
        last = send(client, reqwest::Method::POST, &token, &format!("{TASKS_URL}/{id}"), Some(&request_id), Some(b)).await?;
    }
    if let Some(pid) = &patch.project_id {
        // No request id here: the same id on a second endpoint could be answered with the
        // first call's cached reply. Moving to the same project twice is harmless.
        last = send(client, reqwest::Method::POST, &token, &format!("{TASKS_URL}/{id}/move"), None, Some(json!({ "project_id": pid }))).await?;
    }
    parse_list_task(&last).ok_or_else(|| "bad_response".to_string())
}

/// Delete a task and its subtasks. The UI asks for confirmation before calling.
#[tauri::command]
pub async fn todoist_task_delete(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    id: String,
    request_id: String,
) -> Result<(), String> {
    if !valid_id(&id) || !valid_request_id(&request_id) {
        return Err("bad_request".into());
    }
    let token = todoist_token(td.inner()).await?;
    match send(t.http(), reqwest::Method::DELETE, &token, &format!("{TASKS_URL}/{id}"), Some(&request_id), None).await {
        Ok(_) => Ok(()),
        // Already gone (a retry after the first reply was lost): the goal is met.
        Err(e) if e == "http_404" => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str, extra: Value) -> Value {
        let mut v = json!({ "id": id, "content": "Call Sam", "project_id": "p1", "priority": 4, "checked": false });
        for (k, val) in extra.as_object().unwrap() {
            v[k] = val.clone();
        }
        v
    }

    #[test]
    fn comment_payload_validates_scope_and_trimmed_content() {
        assert_eq!(comment_body("t_1", "  A\nB ", "a1-b2").unwrap(), json!({"task_id": "t_1", "content": "A\nB"}));
        assert!(comment_body("a&project_id=p", "ok", "ab").is_err());
        assert!(comment_body("a", "ok", "ab\r\n").is_err());
        assert!(comment_body("a", "   ", "ab").is_err());
        assert!(comment_body("a", &"é".repeat(1000), "ab").is_ok());
        assert!(comment_body("a", &"é".repeat(1001), "ab").is_err());
    }

    #[test]
    fn comments_hide_deleted_entries_and_attachment_metadata() {
        let note = json!({
            "id": "c1", "content": "A", "posted_at": "2026-12-20T00:00:00Z",
            "file_attachment": {"file_url": "private"}, "posted_uid": "123"
        });
        let mut deleted = note.clone();
        deleted["is_deleted"] = json!(true);
        let rows = parse_comments(&[deleted, note.clone(), note]);
        assert_eq!(serde_json::to_value(rows).unwrap(), json!([
            {"id": "c1", "content": "A", "postedAt": "2026-12-20T00:00:00Z"}
        ]));
        assert!(parse_comment(&json!({"content": "no id"})).is_none());
    }

    #[test]
    fn descriptions_are_optional_and_can_be_cleared() {
        assert!(parse_list_task(&task("a", json!({}))).unwrap().description.is_none());
        for text in ["", "One\nTwo", &"é".repeat(1000)] {
            let body = json!({ "description": text });
            let patch: TaskPatch = serde_json::from_value(body.clone()).unwrap();
            assert_eq!(update_body(&patch).unwrap().as_ref(), Some(&body));
            assert_eq!(parse_list_task(&task("a", body)).unwrap().description.as_deref(), Some(text));
        }
        let long = "x".repeat(1001);
        assert_eq!(parse_list_task(&task("a", json!({"description": long}))).unwrap().description, Some(long.clone()));
        let patch = TaskPatch { description: Some(long), ..Default::default() };
        assert!(update_body(&patch).is_err());
    }

    #[test]
    fn a_task_keeps_the_api_priority_and_the_full_due() {
        let t = parse_list_task(&task("a1", json!({ "due": { "date": "2026-12-16T15:00:00", "string": "tomorrow 3pm", "is_recurring": false } }))).unwrap();
        assert_eq!(t.priority, 4);
        assert_eq!(t.project_id, "p1");
        let d = t.due.unwrap();
        assert_eq!(d.date, "2026-12-16T15:00:00");
        assert_eq!(d.string.as_deref(), Some("tomorrow 3pm"));
        assert!(!d.recurring);
    }

    #[test]
    fn closed_deleted_and_id_less_tasks_are_dropped_and_repeats_merged() {
        let list = vec![
            task("a", json!({})),
            task("b", json!({ "checked": true })),
            task("c", json!({ "is_deleted": true })),
            json!({ "content": "no id" }),
            task("a", json!({})),
        ];
        let ids: Vec<_> = parse_list(&list).into_iter().map(|t| t.id).collect();
        assert_eq!(ids, vec!["a"]);
    }

    #[test]
    fn a_null_or_odd_due_is_none() {
        assert!(parse_list_task(&task("a", json!({ "due": null }))).unwrap().due.is_none());
        assert!(parse_list_task(&task("a", json!({ "due": { "date": "x" } }))).unwrap().due.is_none());
    }

    #[test]
    fn archived_projects_are_left_out() {
        let p = vec![json!({ "id": "1", "name": "Inbox" }), json!({ "id": "2", "name": "Old", "is_archived": true })];
        assert_eq!(parse_projects(&p), vec![ProjectOut { id: "1".into(), name: "Inbox".into() }]);
    }

    #[test]
    fn update_sends_only_what_changed() {
        let p = TaskPatch { content: Some("  New title ".into()), priority: Some(3), ..Default::default() };
        assert_eq!(update_body(&p).unwrap().unwrap(), json!({ "content": "New title", "priority": 3 }));
        let only_project = TaskPatch { project_id: Some("abc".into()), ..Default::default() };
        assert_eq!(update_body(&only_project).unwrap(), None);
    }

    #[test]
    fn an_empty_due_clears_the_date() {
        let p = TaskPatch { due_string: Some("  ".into()), ..Default::default() };
        assert_eq!(update_body(&p).unwrap().unwrap(), json!({ "due_string": "no date" }));
        let p = TaskPatch { due_string: Some("fri 3pm".into()), ..Default::default() };
        assert_eq!(update_body(&p).unwrap().unwrap(), json!({ "due_string": "fri 3pm" }));
    }

    #[test]
    fn bad_values_are_refused() {
        let bad = |p: TaskPatch| update_body(&p).is_err();
        assert!(bad(TaskPatch { content: Some("   ".into()), ..Default::default() }));
        assert!(bad(TaskPatch { content: Some("x".repeat(501)), ..Default::default() }));
        assert!(bad(TaskPatch { due_string: Some("x".repeat(201)), ..Default::default() }));
        assert!(bad(TaskPatch { priority: Some(0), ..Default::default() }));
        assert!(bad(TaskPatch { priority: Some(5), ..Default::default() }));
        assert!(bad(TaskPatch { project_id: Some("../x".into()), ..Default::default() }));
    }

    #[test]
    fn quick_add_reply_gives_the_id_and_whether_a_date_was_found() {
        assert_eq!(
            quick_added(&json!({ "id": "6X7", "due": { "date": "2026-12-16" } })),
            QuickAdded { id: "6X7".into(), has_due: true }
        );
        assert_eq!(quick_added(&json!({ "id": "6X8", "due": null })), QuickAdded { id: "6X8".into(), has_due: false });
        assert_eq!(quick_added(&json!({ "id": 42 })), QuickAdded { id: "42".into(), has_due: false });
        assert_eq!(quick_added(&Value::Null), QuickAdded { id: String::new(), has_due: false });
    }

    #[test]
    fn quick_add_text_is_trimmed_and_capped() {
        assert_eq!(clean_text("  Call Sam tomorrow p1 #Luxvps ", MAX_CONTENT_CHARS).as_deref(), Some("Call Sam tomorrow p1 #Luxvps"));
        assert!(clean_text("   ", MAX_CONTENT_CHARS).is_none());
        assert!(clean_text(&"a".repeat(501), MAX_CONTENT_CHARS).is_none());
    }
}
