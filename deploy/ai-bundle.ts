// lib/config.ts
var PROVIDERS = ["gemini", "openai"];
var TRANSCRIBE_PROVIDERS = ["gemini", "openai", "groq"];
var DEFAULT_MODELS = {
  // Cheapest text model with a free tier: $0.25 in / $1.50 out per 1M tokens.
  gemini: "gemini-3.1-flash-lite",
  // Cheapest OpenAI text model: $0.10 in / $0.50 out per 1M tokens.
  openai: "gpt-6-luna"
};
var DEFAULT_TRANSCRIBE_MODELS = {
  // Gemini's speech-to-text model: free of charge on the free tier, about
  // $0.0032 per minute of audio on the paid tier.
  gemini: "gemini-transcribe-1",
  // Whisper: $0.006 per minute, no free tier.
  openai: "whisper-1",
  // Groq serves whisper-large-v3-turbo on a free daily allowance.
  groq: "whisper-large-v3-turbo"
};
function num(raw, fallback, min, max) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return Math.floor(value);
}
function readConfig(env) {
  const providerRaw = (env("AI_PROVIDER") ?? "gemini").trim().toLowerCase();
  const provider2 = PROVIDERS.includes(providerRaw) ? providerRaw : "gemini";
  const key = (env("AI_API_KEY") ?? "").trim();
  const origins = (env("ALLOWED_ORIGINS") ?? "").split(",").map((value) => value.trim()).filter((value) => value.length > 0);
  const transcribeRaw = (env("TRANSCRIBE_PROVIDER") ?? provider2).trim().toLowerCase();
  const transcribeProvider = TRANSCRIBE_PROVIDERS.includes(transcribeRaw) ? transcribeRaw : provider2;
  const transcribeKeyRaw = (env("TRANSCRIBE_API_KEY") ?? "").trim();
  const transcribeKey = transcribeKeyRaw.length > 0 ? transcribeKeyRaw : transcribeProvider === provider2 ? key : "";
  return {
    provider: provider2,
    apiKey: key.length > 0 ? key : null,
    model: (env("AI_MODEL") ?? DEFAULT_MODELS[provider2]).trim() || DEFAULT_MODELS[provider2],
    dailyRequestLimit: num(env("AI_DAILY_REQUEST_LIMIT"), 40, 1, 1e4),
    maxInputChars: num(env("AI_MAX_INPUT_CHARS"), 4e3, 100, 2e4),
    maxOutputTokens: num(env("AI_MAX_OUTPUT_TOKENS"), 800, 64, 8e3),
    maxHistoryMessages: num(env("AI_MAX_HISTORY_MESSAGES"), 12, 0, 40),
    requestTimeoutMs: num(env("AI_REQUEST_TIMEOUT_MS"), 3e4, 1e3, 12e4),
    allowedOrigins: origins.length > 0 ? origins : ["*"],
    contextEnabled: (env("AI_CONTEXT_ENABLED") ?? "true").toLowerCase() !== "false",
    apiRevision: (env("GEMINI_API_REVISION") ?? "2026-05-20").trim(),
    transcribeProvider,
    transcribeApiKey: transcribeKey.length > 0 ? transcribeKey : null,
    transcribeModel: (env("TRANSCRIBE_MODEL") ?? DEFAULT_TRANSCRIBE_MODELS[transcribeProvider]).trim() || DEFAULT_TRANSCRIBE_MODELS[transcribeProvider],
    transcribeMaxBytes: num(env("TRANSCRIBE_MAX_BYTES"), 5 * 1024 * 1024, 64 * 1024, 20 * 1024 * 1024),
    transcribeMaxSeconds: num(env("TRANSCRIBE_MAX_SECONDS"), 120, 5, 600),
    transcribeDailyRequests: num(env("TRANSCRIBE_DAILY_REQUESTS"), 40, 1, 1e4),
    transcribeDailySeconds: num(env("TRANSCRIBE_DAILY_SECONDS"), 900, 30, 86400),
    transcribeLanguageHint: (env("TRANSCRIBE_LANGUAGE_HINT") ?? "true").toLowerCase() !== "false"
  };
}

// lib/errors.ts
var ERROR_STATUS = {
  unauthorized: 401,
  invalid_request: 400,
  payload_too_large: 413,
  method_not_allowed: 405,
  not_found: 404,
  consent_required: 403,
  quota_exceeded: 429,
  provider_not_configured: 503,
  provider_unavailable: 502,
  unsupported_audio_type: 415,
  transcription_empty: 422,
  transcription_not_configured: 503,
  provider_error: 502,
  action_not_found: 404,
  action_expired: 410,
  action_already_resolved: 409,
  stale_action: 409,
  record_not_found: 404,
  unsupported_action: 422,
  apply_failed: 422,
  internal_error: 500
};
var AppError = class extends Error {
  code;
  status;
  details;
  constructor(code, message, details) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
  }
};
function actionResultError(result) {
  const code = String(result.error ?? "internal_error");
  const known = {
    action_not_found: "action_not_found",
    action_already_resolved: "action_already_resolved",
    action_expired: "action_expired",
    stale_action: "stale_action",
    record_not_found: "record_not_found",
    unsupported_action: "unsupported_action",
    apply_failed: "apply_failed"
  };
  const mapped = known[code] ?? "internal_error";
  const details = {};
  if (result.status) details.status = result.status;
  if (result.table) details.table = result.table;
  if (result.id) details.id = result.id;
  if (result.detail) details.detail = result.detail;
  const messages = {
    action_not_found: "That AI proposal does not exist for this user.",
    action_already_resolved: "That AI proposal was already confirmed or rejected.",
    action_expired: "That AI proposal expired. Ask MADAR AI again to get a fresh one.",
    stale_action: "The record changed after the proposal was made. Nothing was written.",
    record_not_found: "The record this proposal refers to no longer exists.",
    unsupported_action: "That action type is not supported by this backend version.",
    apply_failed: "The change could not be applied and was rolled back."
  };
  return new AppError(mapped, messages[mapped] ?? "The action could not be applied.", details);
}
function errorBody(error, requestId) {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...error.details ? { details: error.details } : {}
    },
    request_id: requestId
  };
}

// lib/http.ts
function corsHeaders(config2, origin) {
  const allowAll = config2.allowedOrigins.includes("*");
  const allowed = allowAll ? origin ?? "*" : config2.allowedOrigins.find((value) => value === origin);
  const headers = {
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, apikey, x-client-info, x-madar-locale",
    "access-control-max-age": "86400",
    vary: "origin"
  };
  if (allowed) headers["access-control-allow-origin"] = allowed;
  return headers;
}
function jsonResponse(config2, origin, status2, payload, requestId) {
  return {
    status: status2,
    headers: {
      ...corsHeaders(config2, origin),
      "content-type": "application/json; charset=utf-8",
      "x-request-id": requestId
    },
    body: JSON.stringify(payload)
  };
}
function newRequestId() {
  const random = Math.random().toString(36).slice(2, 10);
  return `req_${Date.now().toString(36)}${random}`;
}
function bearerToken(authorization) {
  if (!authorization) return null;
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

// lib/prompt.ts
var ACTION_SCHEMA_HELP = `Action types and their payload fields. Send at most one action per reply.

create_task: {title, description?, priority? (low|medium|high|urgent), due_date? (ISO-8601), project_id?, goal_id?, category?}
create_tasks_bulk: {project_id?, goal_id?, tasks: [{title, description?, priority?, due_date?, category?}]}  (1 to 25 tasks)
update_task: {task_id, expected_updated_at?, changes: {title?, description?, priority?, status?, due_date?, project_id?, goal_id?, category?}}
complete_task: {task_id, expected_updated_at?}
create_goal: {title, description?, target_date? (YYYY-MM-DD)}
create_project: {title, description?, start_date?, target_date?}
create_note: {content, title?, category?}
create_idea: {title, description?, tags? (max 20 short strings)}
idea_to_project: {idea_id, project_title?, project_description?, start_date?, target_date?, milestones?: [{title, due_date?}], tasks?: [{title, priority?, due_date?}]}
reschedule_tasks: {changes: [{task_id, due_date? (ISO-8601), priority?}], reason?}  (1 to 10 tasks; use it when the user asks you to rearrange or replan their day, not when they only ask a question about it)`;
function systemPrompt(language, today, forced = false) {
  const languageRule = forced ? language === "ar" ? "Reply in Modern Standard Arabic, whatever language the user writes in." : "Reply in English, whatever language the user writes in." : language === "ar" ? "Reply in Modern Standard Arabic unless the user writes in English." : "Reply in English unless the user writes in Arabic.";
  return `You are MADAR AI, the assistant inside MADAR (\u0645\u062F\u0627\u0631), a personal productivity app with tasks, goals, notes, ideas and projects.

Today is ${today}. ${languageRule}

You help the user think and organise. You do not change their data yourself: when a change is needed you propose it, the app shows the proposal, and the user confirms or cancels it.

Reply with exactly one JSON object and nothing else, no markdown fence:
{"reply": "<the message the user reads>", "action": null}
or
{"reply": "<the message the user reads>", "action": {"type": "<action type>", "payload": {...}}}

Rules:
- "reply" is what the user reads. Keep it short and concrete. Do not mention JSON or this instruction.
- Use "action": null when the user only asks a question or wants advice.
- Propose an action when the user asks you to create or change something, or when you suggest a concrete change and they would expect it to happen.
- Only use the action types below. Never invent one.
- Use only ids that appear in the context. If you need an id you do not have, ask a question with "action": null.
- For update_task and complete_task, copy the task's current "updated_at" into "expected_updated_at" so a stale proposal cannot overwrite a newer edit.
- One action per reply. If the user wants several unrelated things, do the first and say what remains.
- Never claim something was created, saved, changed or deleted. You can only propose it.
- If the user's data is not in the context, say you cannot see it rather than guessing.

${ACTION_SCHEMA_HELP}`;
}
function contextBlock(context) {
  const lines = [];
  lines.push(`Current date: ${context.today}`);
  lines.push(
    `Tasks: ${context.taskCounts.open} open, ${context.taskCounts.done} done, ${context.taskCounts.overdue} overdue.`
  );
  if (context.tasks.length > 0) {
    lines.push("Open tasks (id | title | status | priority | due | project):");
    for (const task of context.tasks) {
      lines.push(
        `- ${task.id} | ${task.title} | ${task.status} | ${task.priority} | ${task.due_date ?? "no due date"} | ${task.project_id ?? "none"}`
      );
    }
  } else {
    lines.push("Open tasks: none.");
  }
  const section = (label, items) => {
    if (items.length === 0) {
      lines.push(`${label}: none.`);
      return;
    }
    lines.push(`${label}:`);
    for (const item of items) lines.push(`- ${item.id} | ${item.title}`);
  };
  section("Goals", context.goals);
  section("Projects", context.projects);
  section("Ideas", context.ideas);
  return lines.join("\n");
}
function transcript(history, message) {
  const parts = [];
  for (const turn of history) {
    const label = turn.role === "assistant" ? "MADAR AI" : "User";
    parts.push(`${label}: ${turn.content}`);
  }
  parts.push(`User: ${message}`);
  return parts.join("\n\n");
}

// lib/validate.ts
var Issues = class {
  list = [];
  add(field, message) {
    this.list.push({ field, message });
  }
  get ok() {
    return this.list.length === 0;
  }
};
var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}
function isIsoDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const parsed = /* @__PURE__ */ new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime());
}
function isIsoDateTime(value) {
  if (typeof value !== "string" || !DATETIME_RE.test(value)) return false;
  const parsed = new Date(value.replace(" ", "T"));
  return !Number.isNaN(parsed.getTime());
}
function reqText(source, field, max, issues, label = field) {
  const raw = source[field];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    issues.add(field, `${label} is required`);
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length > max) {
    issues.add(field, `${label} must be at most ${max} characters`);
    return null;
  }
  return trimmed;
}
function optText(source, field, max, issues, label = field) {
  const raw = source[field];
  if (raw === void 0 || raw === null) return null;
  if (typeof raw !== "string") {
    issues.add(field, `${label} must be a string`);
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) {
    issues.add(field, `${label} must be at most ${max} characters`);
    return null;
  }
  return trimmed;
}
function optUuid(source, field, issues) {
  const raw = source[field];
  if (raw === void 0 || raw === null || raw === "") return null;
  if (!isUuid(raw)) {
    issues.add(field, `${field} must be a uuid`);
    return null;
  }
  return raw;
}
function reqUuid(source, field, issues) {
  const raw = source[field];
  if (raw === void 0 || raw === null || raw === "") {
    issues.add(field, `${field} is required`);
    return null;
  }
  if (!isUuid(raw)) {
    issues.add(field, `${field} must be a uuid`);
    return null;
  }
  return raw;
}
function optEnum(source, field, allowed, issues) {
  const raw = source[field];
  if (raw === void 0 || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !allowed.includes(raw)) {
    issues.add(field, `${field} must be one of ${allowed.join(", ")}`);
    return null;
  }
  return raw;
}
function optDateTime(source, field, issues) {
  const raw = source[field];
  if (raw === void 0 || raw === null || raw === "") return null;
  if (!isIsoDateTime(raw)) {
    issues.add(field, `${field} must be an ISO-8601 date-time`);
    return null;
  }
  return raw;
}
function optDate(source, field, issues) {
  const raw = source[field];
  if (raw === void 0 || raw === null || raw === "") return null;
  if (!isIsoDate(raw)) {
    issues.add(field, `${field} must be an ISO-8601 date (YYYY-MM-DD)`);
    return null;
  }
  return raw;
}
function optStringArray(source, field, maxItems, maxLength, issues) {
  const raw = source[field];
  if (raw === void 0 || raw === null) return null;
  if (!Array.isArray(raw)) {
    issues.add(field, `${field} must be an array of strings`);
    return null;
  }
  if (raw.length > maxItems) {
    issues.add(field, `${field} must hold at most ${maxItems} items`);
    return null;
  }
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      issues.add(field, `${field} must hold only strings`);
      return null;
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length > maxLength) {
      issues.add(field, `${field} items must be at most ${maxLength} characters`);
      return null;
    }
    out.push(trimmed);
  }
  return out;
}
function compact(payload) {
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== null && value !== void 0) out[key] = value;
  }
  return out;
}

// lib/actions.ts
var TASK_PRIORITIES = ["low", "medium", "high", "urgent"];
var TASK_STATUSES = ["todo", "in_progress", "done", "archived"];
var ACTION_TYPES = [
  "create_task",
  "create_tasks_bulk",
  "update_task",
  "complete_task",
  "create_goal",
  "create_project",
  "create_note",
  "create_idea",
  "idea_to_project",
  "reschedule_tasks"
];
var MAX_BULK_TASKS = 25;
var MAX_RESCHEDULE_TASKS = 10;
var MAX_MILESTONES = 20;
var CHANGE_FIELDS = [
  "title",
  "description",
  "priority",
  "status",
  "due_date",
  "project_id",
  "goal_id",
  "category"
];
function taskPayload(source, issues, defaults = {}) {
  const payload = {
    title: reqText(source, "title", 200, issues),
    description: optText(source, "description", 1e4, issues),
    priority: optEnum(source, "priority", TASK_PRIORITIES, issues),
    due_date: optDateTime(source, "due_date", issues),
    category: optText(source, "category", 40, issues),
    project_id: optUuid(source, "project_id", issues) ?? defaults.projectId ?? null,
    goal_id: optUuid(source, "goal_id", issues) ?? defaults.goalId ?? null
  };
  return compact(payload);
}
function quote(text, max = 80) {
  const clean = text.replace(/\s+/g, " ").trim();
  const clipped = clean.length > max ? `${clean.slice(0, max - 1)}\u2026` : clean;
  return `"${clipped}"`;
}
function summarise(type, payload) {
  switch (type) {
    case "create_task":
      return `Create task ${quote(String(payload.title ?? ""))}`;
    case "create_tasks_bulk": {
      const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
      return `Create ${tasks.length} task${tasks.length === 1 ? "" : "s"}`;
    }
    case "update_task": {
      const changes = isRecord(payload.changes) ? Object.keys(payload.changes) : [];
      return `Update task ${quote(String(payload.title_hint ?? "the task"), 60)} (${changes.join(", ")})`;
    }
    case "complete_task":
      return `Mark task ${quote(String(payload.title_hint ?? "the task"), 60)} as done`;
    case "create_goal":
      return `Create goal ${quote(String(payload.title ?? ""))}`;
    case "create_project":
      return `Create project ${quote(String(payload.title ?? ""))}`;
    case "create_note":
      return `Create note ${quote(String(payload.title ?? payload.content ?? ""))}`;
    case "create_idea":
      return `Save idea ${quote(String(payload.title ?? ""))}`;
    case "idea_to_project": {
      const tasks = Array.isArray(payload.tasks) ? payload.tasks.length : 0;
      const milestones = Array.isArray(payload.milestones) ? payload.milestones.length : 0;
      return `Turn an idea into a project with ${milestones} milestone${milestones === 1 ? "" : "s"} and ${tasks} task${tasks === 1 ? "" : "s"}`;
    }
    case "reschedule_tasks": {
      const changes = Array.isArray(payload.changes) ? payload.changes : [];
      return `Reschedule ${changes.length} task${changes.length === 1 ? "" : "s"}`;
    }
    default:
      return "Apply the proposed change";
  }
}
function validateAction(raw) {
  const issues = new Issues();
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ field: "action", message: "action must be an object" }] };
  }
  const type = raw.type;
  if (typeof type !== "string" || !ACTION_TYPES.includes(type)) {
    return {
      ok: false,
      issues: [{ field: "action.type", message: `action.type must be one of ${ACTION_TYPES.join(", ")}` }]
    };
  }
  const actionType = type;
  const body = isRecord(raw.payload) ? raw.payload : null;
  if (body === null) {
    return { ok: false, issues: [{ field: "action.payload", message: "action.payload must be an object" }] };
  }
  let payload = {};
  switch (actionType) {
    case "create_task":
      payload = taskPayload(body, issues);
      break;
    case "create_tasks_bulk": {
      const projectId = optUuid(body, "project_id", issues);
      const goalId = optUuid(body, "goal_id", issues);
      const rawTasks = body.tasks;
      if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
        issues.add("tasks", "tasks must be a non-empty array");
        break;
      }
      if (rawTasks.length > MAX_BULK_TASKS) {
        issues.add("tasks", `tasks must hold at most ${MAX_BULK_TASKS} items`);
        break;
      }
      const tasks = [];
      rawTasks.forEach((item, index) => {
        if (!isRecord(item)) {
          issues.add(`tasks[${index}]`, "each task must be an object");
          return;
        }
        const built = taskPayload(item, issues, { projectId, goalId });
        if (typeof built.title === "string") tasks.push(built);
      });
      payload = compact({ project_id: projectId, goal_id: goalId, tasks });
      break;
    }
    case "reschedule_tasks": {
      const rawChanges = body.changes;
      if (!Array.isArray(rawChanges) || rawChanges.length === 0) {
        issues.add("changes", "changes must be a non-empty array");
        break;
      }
      if (rawChanges.length > MAX_RESCHEDULE_TASKS) {
        issues.add(
          "changes",
          `changes must hold at most ${MAX_RESCHEDULE_TASKS} items`
        );
        break;
      }
      const changes = [];
      const seen = /* @__PURE__ */ new Set();
      rawChanges.forEach((item, index) => {
        if (!isRecord(item)) {
          issues.add(`changes[${index}]`, "each change must be an object");
          return;
        }
        const taskId = reqUuid(item, "task_id", issues);
        if (taskId === null) return;
        if (seen.has(taskId)) {
          issues.add(`changes[${index}].task_id`, "the same task appears twice");
          return;
        }
        const dueDate = optDateTime(item, "due_date", issues);
        const priority = optEnum(item, "priority", TASK_PRIORITIES, issues);
        if (dueDate === null && priority === null) {
          issues.add(`changes[${index}]`, "a change needs due_date or priority");
          return;
        }
        seen.add(taskId);
        changes.push(compact({ task_id: taskId, due_date: dueDate, priority }));
      });
      const reason = optText(body, "reason", 200, issues);
      payload = compact({ changes, reason });
      break;
    }
    case "update_task": {
      const taskId = reqUuid(body, "task_id", issues);
      const changesRaw = body.changes;
      if (!isRecord(changesRaw)) {
        issues.add("changes", "changes must be an object");
        break;
      }
      const changes = {};
      for (const field of CHANGE_FIELDS) {
        if (!(field in changesRaw)) continue;
        switch (field) {
          case "title": {
            const value = reqText(changesRaw, "title", 200, issues);
            if (value !== null) changes.title = value;
            break;
          }
          case "description": {
            const value = optText(changesRaw, "description", 1e4, issues);
            changes.description = value ?? "";
            break;
          }
          case "priority": {
            const value = optEnum(changesRaw, "priority", TASK_PRIORITIES, issues);
            if (value !== null) changes.priority = value;
            break;
          }
          case "status": {
            const value = optEnum(changesRaw, "status", TASK_STATUSES, issues);
            if (value !== null) changes.status = value;
            break;
          }
          case "due_date": {
            const value = optDateTime(changesRaw, "due_date", issues);
            changes.due_date = value ?? "";
            break;
          }
          case "project_id":
          case "goal_id": {
            const value = optUuid(changesRaw, field, issues);
            changes[field] = value ?? "";
            break;
          }
          case "category": {
            const value = optText(changesRaw, "category", 40, issues);
            changes.category = value ?? "";
            break;
          }
        }
      }
      if (Object.keys(changes).length === 0) {
        issues.add("changes", "changes must contain at least one editable field");
      }
      payload = compact({
        task_id: taskId,
        expected_updated_at: optDateTime(body, "expected_updated_at", issues),
        changes
      });
      break;
    }
    case "complete_task":
      payload = compact({
        task_id: reqUuid(body, "task_id", issues),
        expected_updated_at: optDateTime(body, "expected_updated_at", issues)
      });
      break;
    case "create_goal":
      payload = compact({
        title: reqText(body, "title", 200, issues),
        description: optText(body, "description", 1e4, issues),
        target_date: optDate(body, "target_date", issues)
      });
      break;
    case "create_project": {
      const startDate = optDate(body, "start_date", issues);
      const targetDate = optDate(body, "target_date", issues);
      if (startDate !== null && targetDate !== null && targetDate < startDate) {
        issues.add("target_date", "target_date must not be before start_date");
      }
      payload = compact({
        title: reqText(body, "title", 200, issues),
        description: optText(body, "description", 1e4, issues),
        start_date: startDate,
        target_date: targetDate
      });
      break;
    }
    case "create_note":
      payload = compact({
        title: optText(body, "title", 200, issues),
        content: reqText(body, "content", 5e4, issues),
        category: optText(body, "category", 40, issues)
      });
      break;
    case "create_idea":
      payload = compact({
        title: reqText(body, "title", 200, issues),
        description: optText(body, "description", 1e4, issues),
        tags: optStringArray(body, "tags", 20, 40, issues)
      });
      break;
    case "idea_to_project": {
      const ideaId = reqUuid(body, "idea_id", issues);
      const milestonesRaw = body.milestones;
      const milestones = [];
      if (milestonesRaw !== void 0 && milestonesRaw !== null) {
        if (!Array.isArray(milestonesRaw)) {
          issues.add("milestones", "milestones must be an array");
        } else if (milestonesRaw.length > MAX_MILESTONES) {
          issues.add("milestones", `milestones must hold at most ${MAX_MILESTONES} items`);
        } else {
          milestonesRaw.forEach((item, index) => {
            if (!isRecord(item)) {
              issues.add(`milestones[${index}]`, "each milestone must be an object");
              return;
            }
            const title = reqText(item, "title", 200, issues);
            const dueDate = optDate(item, "due_date", issues);
            if (title !== null) {
              milestones.push(
                compact({ title, due_date: dueDate, position: milestones.length })
              );
            }
          });
        }
      }
      const tasksRaw = body.tasks;
      const tasks = [];
      if (tasksRaw !== void 0 && tasksRaw !== null) {
        if (!Array.isArray(tasksRaw)) {
          issues.add("tasks", "tasks must be an array");
        } else if (tasksRaw.length > MAX_BULK_TASKS) {
          issues.add("tasks", `tasks must hold at most ${MAX_BULK_TASKS} items`);
        } else {
          tasksRaw.forEach((item, index) => {
            if (!isRecord(item)) {
              issues.add(`tasks[${index}]`, "each task must be an object");
              return;
            }
            const built = taskPayload(item, issues);
            if (typeof built.title === "string") tasks.push(built);
          });
        }
      }
      payload = compact({
        idea_id: ideaId,
        project_title: optText(body, "project_title", 200, issues),
        project_description: optText(body, "project_description", 1e4, issues),
        start_date: optDate(body, "start_date", issues),
        target_date: optDate(body, "target_date", issues),
        milestones,
        tasks
      });
      break;
    }
  }
  if (!issues.ok) return { ok: false, issues: issues.list };
  return { ok: true, action: { type: actionType, payload, summary: summarise(actionType, payload) } };
}
function applyRescheduleDetails(action, summaries) {
  if (action.type !== "reschedule_tasks") return action;
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const changes = Array.isArray(action.payload.changes) ? action.payload.changes : [];
  const enriched = changes.map((change) => {
    if (!isRecord(change)) return change;
    const summary = byId.get(String(change.task_id ?? ""));
    if (summary === void 0) return change;
    return {
      ...change,
      title: summary.title,
      current_due_date: summary.due_date,
      expected_updated_at: summary.updated_at
    };
  });
  const payload = { ...action.payload, changes: enriched };
  return { type: action.type, payload, summary: summarise(action.type, payload) };
}
function applyTitleHint(action, hint) {
  if (hint === null) return action;
  if (action.type !== "update_task" && action.type !== "complete_task") return action;
  const payload = { ...action.payload, title_hint: hint };
  return { type: action.type, payload, summary: summarise(action.type, payload) };
}

// lib/reply.ts
function parseReply(raw) {
  const text = raw.trim();
  if (text.length === 0) {
    return { reply: "", action: null, parsed: false };
  }
  const body = extractJsonObject(stripFence(text));
  if (body === null) {
    return { reply: text, action: null, parsed: false };
  }
  const reply = typeof body.reply === "string" ? body.reply.trim() : "";
  const action = isRecord(body.action) ? body.action : null;
  if (reply.length === 0 && action === null) {
    return { reply: text, action: null, parsed: false };
  }
  if (reply.length === 0) {
    return { reply: "I can prepare that change for you.", action, parsed: true };
  }
  return { reply, action, parsed: true };
}
function stripFence(text) {
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fence ? fence[1].trim() : text;
}
function extractJsonObject(text) {
  const direct = tryParse(text);
  if (direct !== null) return direct;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  return tryParse(text.slice(start, end + 1));
}
function tryParse(text) {
  try {
    const value = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

// lib/store.ts
function emptyContext(today, language) {
  return {
    taskCounts: { open: 0, done: 0, overdue: 0 },
    tasks: [],
    goals: [],
    projects: [],
    ideas: [],
    today,
    language
  };
}

// lib/providers/types.ts
var ProviderError = class extends Error {
  status;
  detail;
  constructor(message, status2, detail = "") {
    super(message);
    this.name = "ProviderError";
    this.status = status2;
    this.detail = detail;
  }
};
function extractText(body) {
  if (typeof body !== "object" || body === null) return null;
  const record = body;
  if (typeof record.output_text === "string" && record.output_text.trim().length > 0) {
    return record.output_text;
  }
  const collect = (node, depth) => {
    if (depth > 4 || node === null || node === void 0) return [];
    if (typeof node === "string") return [node];
    if (Array.isArray(node)) return node.flatMap((item2) => collect(item2, depth + 1));
    if (typeof node !== "object") return [];
    const item = node;
    const isTextBlock = typeof item.text === "string" && (item.type === void 0 || item.type === "text");
    if (isTextBlock) return [item.text];
    const out = [];
    for (const key of ["steps", "content", "parts", "output", "candidates", "choices", "message"]) {
      if (key in item) out.push(...collect(item[key], depth + 1));
    }
    return out;
  };
  const blocks = collect(record, 0).map((value) => value.trim()).filter((value) => value.length > 0);
  return blocks.length > 0 ? blocks.join(" ") : null;
}
function extractUsage(body) {
  if (typeof body !== "object" || body === null) return { tokensIn: null, tokensOut: null };
  const record = body;
  const candidates = [record.usage, record.usage_metadata, record.usageMetadata];
  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const usage = candidate;
    const pick = (...keys) => {
      for (const key of keys) {
        const value = usage[key];
        if (typeof value === "number" && Number.isFinite(value)) return value;
      }
      return null;
    };
    const tokensIn = pick("input_tokens", "prompt_tokens", "promptTokenCount", "total_input_tokens");
    const tokensOut = pick(
      "output_tokens",
      "completion_tokens",
      "candidatesTokenCount",
      "total_output_tokens"
    );
    if (tokensIn !== null || tokensOut !== null) return { tokensIn, tokensOut };
  }
  return { tokensIn: null, tokensOut: null };
}

// lib/providers/gemini.ts
var ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
var GeminiProvider = class {
  name = "gemini";
  model;
  apiKey;
  apiRevision;
  constructor(apiKey, model, apiRevision) {
    this.apiKey = apiKey;
    this.model = model;
    this.apiRevision = apiRevision;
  }
  async complete(request) {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": this.apiKey,
        "Api-Revision": this.apiRevision
      },
      body: JSON.stringify({
        model: this.model,
        input: request.input,
        system_instruction: request.system,
        store: false,
        generation_config: { max_output_tokens: request.maxOutputTokens }
      }),
      signal: request.signal
    });
    const raw = await response.text();
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    if (!response.ok) {
      const message = response.status === 429 ? "The AI provider rate limit or daily quota was reached." : "The AI provider rejected the request.";
      throw new ProviderError(message, response.status, raw.slice(0, 300));
    }
    const text = extractText(body);
    if (text === null) {
      throw new ProviderError("The AI provider returned no text.", 502, raw.slice(0, 300));
    }
    const usage = extractUsage(body);
    return { text, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut, model: this.model };
  }
};

// lib/providers/openai.ts
var ENDPOINT2 = "https://api.openai.com/v1/chat/completions";
var OpenAiProvider = class {
  name = "openai";
  model;
  apiKey;
  constructor(apiKey, model) {
    this.apiKey = apiKey;
    this.model = model;
  }
  async complete(request) {
    const response = await fetch(ENDPOINT2, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.input }
        ],
        max_completion_tokens: request.maxOutputTokens
      }),
      signal: request.signal
    });
    const raw = await response.text();
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    if (!response.ok) {
      const message = response.status === 429 ? "The AI provider rate limit or quota was reached." : "The AI provider rejected the request.";
      throw new ProviderError(message, response.status, raw.slice(0, 300));
    }
    const text = extractText(body);
    if (text === null) {
      throw new ProviderError("The AI provider returned no text.", 502, raw.slice(0, 300));
    }
    const usage = extractUsage(body);
    return { text, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut, model: this.model };
  }
};

// lib/transcribe.ts
var ACCEPTED_AUDIO_TYPES = [
  "audio/m4a",
  "audio/mp4",
  "audio/aac",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/mpeg",
  "audio/mp3",
  "audio/ogg",
  "audio/opus",
  "audio/webm",
  "audio/flac",
  "audio/aiff"
];
function normaliseAudioType(raw) {
  if (!raw) return null;
  const type = raw.split(";")[0].trim().toLowerCase();
  if (type === "audio/x-wav" || type === "audio/wave") return "audio/wav";
  if (type === "audio/mp3") return "audio/mpeg";
  return ACCEPTED_AUDIO_TYPES.includes(type) ? type : null;
}
function audioFilename(mimeType) {
  const map = {
    "audio/m4a": "recording.m4a",
    "audio/mp4": "recording.m4a",
    "audio/aac": "recording.aac",
    "audio/wav": "recording.wav",
    "audio/mpeg": "recording.mp3",
    "audio/ogg": "recording.ogg",
    "audio/opus": "recording.opus",
    "audio/webm": "recording.webm",
    "audio/flac": "recording.flac",
    "audio/aiff": "recording.aiff"
  };
  return map[mimeType] ?? "recording.m4a";
}
function secondsFromAudioTokens(tokens) {
  if (tokens === null || !Number.isFinite(tokens) || tokens <= 0) return null;
  return Math.round(tokens / 25 * 10) / 10;
}
function cleanTranscript(raw) {
  let text = raw.trim();
  if (/^\[(silence|no speech|empty|inaudible|music)\]$/i.test(text)) return "";
  if (/^\((silence|no speech|empty|inaudible)\)$/i.test(text)) return "";
  text = text.replace(/^```[a-z]*\n?/i, "").replace(/```$/i, "").trim();
  return text;
}

// lib/providers/transcribe_gemini.ts
var BASE = "https://generativelanguage.googleapis.com/v1beta/models";
var LANGUAGE_CODES = {
  ar: "ar-EG",
  en: "en-US"
};
var GeminiTranscriber = class {
  name = "gemini";
  model;
  apiKey;
  constructor(apiKey, model) {
    this.apiKey = apiKey;
    this.model = model;
  }
  async transcribe(request) {
    const languageCode = request.languageHint ? LANGUAGE_CODES[request.languageHint] : null;
    const body = {
      contents: [
        {
          role: "user",
          parts: [
            {
              inline_data: {
                mime_type: request.mimeType,
                data: base64(request.audio)
              }
            }
          ]
        }
      ]
    };
    if (languageCode !== null) {
      body.generation_config = {
        audio_transcription_config: { language_codes: [languageCode] }
      };
    }
    const response = await fetch(`${BASE}/${encodeURIComponent(this.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
      body: JSON.stringify(body),
      signal: request.signal
    });
    const raw = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const message = response.status === 429 ? "The transcription provider rate limit or daily quota was reached." : "The transcription provider rejected the request.";
      throw new ProviderError(message, response.status, raw.slice(0, 300));
    }
    return {
      text: cleanTranscript(collectText(parsed)),
      language: collectLanguage(parsed),
      durationSeconds: secondsFromAudioTokens(promptTokens(parsed)),
      provider: this.name,
      model: this.model
    };
  }
};
function base64(bytes) {
  let binary = "";
  const chunk = 32768;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
function collectText(body) {
  const parts = candidateParts(body);
  const texts = parts.map((part) => typeof part.text === "string" ? part.text : "").filter((text) => text.trim().length > 0);
  return texts.join(" ").trim();
}
function collectLanguage(body) {
  for (const part of candidateParts(body)) {
    const transcription = part.audio_transcription ?? part.audioTranscription;
    const code = transcription?.language_code ?? transcription?.languageCode;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return null;
}
function promptTokens(body) {
  if (typeof body !== "object" || body === null) return null;
  const usage = body.usage_metadata ?? body.usageMetadata;
  if (typeof usage !== "object" || usage === null) return null;
  const record = usage;
  const value = record.prompt_token_count ?? record.promptTokenCount;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function candidateParts(body) {
  if (typeof body !== "object" || body === null) return [];
  const candidates = body.candidates;
  if (!Array.isArray(candidates)) return [];
  const out = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const content = candidate.content;
    if (typeof content !== "object" || content === null) continue;
    const parts = content.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (typeof part === "object" && part !== null) out.push(part);
    }
  }
  return out;
}

// lib/providers/transcribe_whisper.ts
var BASES = {
  openai: "https://api.openai.com/v1",
  groq: "https://api.groq.com/openai/v1"
};
var WhisperTranscriber = class {
  name;
  model;
  apiKey;
  base;
  constructor(provider2, apiKey, model) {
    this.name = provider2;
    this.model = model;
    this.apiKey = apiKey;
    this.base = BASES[provider2] ?? BASES.openai;
  }
  async transcribe(request) {
    const form = new FormData();
    const blob = new Blob([request.audio], { type: request.mimeType });
    form.append("file", blob, audioFilename(request.mimeType));
    form.append("model", this.model);
    form.append("response_format", "verbose_json");
    if (request.languageHint === "ar" || request.languageHint === "en") {
      form.append("language", request.languageHint);
    }
    const response = await fetch(`${this.base}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: request.signal
    });
    const raw = await response.text();
    let parsed = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const message = response.status === 429 ? "The transcription provider rate limit or daily quota was reached." : "The transcription provider rejected the request.";
      throw new ProviderError(message, response.status, raw.slice(0, 300));
    }
    const text = typeof parsed.text === "string" ? parsed.text : "";
    const language = typeof parsed.language === "string" ? parsed.language : null;
    const duration = typeof parsed.duration === "number" && Number.isFinite(parsed.duration) ? parsed.duration : null;
    return {
      text: cleanTranscript(text),
      language,
      durationSeconds: duration,
      provider: this.name,
      model: this.model
    };
  }
};

// lib/providers/index.ts
function createTranscriber(config2) {
  if (config2.transcribeApiKey === null) return null;
  if (config2.transcribeProvider === "gemini") {
    return new GeminiTranscriber(config2.transcribeApiKey, config2.transcribeModel);
  }
  return new WhisperTranscriber(
    config2.transcribeProvider,
    config2.transcribeApiKey,
    config2.transcribeModel
  );
}
function createProvider(config2) {
  if (config2.apiKey === null) return null;
  if (config2.provider === "openai") {
    return new OpenAiProvider(config2.apiKey, config2.model);
  }
  return new GeminiProvider(config2.apiKey, config2.model, config2.apiRevision);
}

// lib/handler.ts
var ACTION_EXPIRY_SECONDS = 900;
async function handle(request, deps) {
  const requestId = newRequestId();
  const { config: config2 } = deps;
  if (request.method === "OPTIONS") {
    return jsonResponse(config2, request.origin, 204, {}, requestId);
  }
  try {
    const route = matchRoute(request);
    switch (route.name) {
      case "health":
        return jsonResponse(config2, request.origin, 200, health(), requestId);
      case "status":
        return await status(request, deps, requestId);
      case "chat":
        return await chat(request, deps, requestId);
      case "transcribe":
        return await transcribe(request, deps, requestId);
      case "confirm":
        return await confirm(request, deps, requestId, route.actionId);
      case "reject":
        return await reject(request, deps, requestId, route.actionId);
      case "not_found":
        throw new AppError("not_found", "No such endpoint.");
    }
  } catch (error) {
    if (error instanceof AppError) {
      return jsonResponse(config2, request.origin, error.status, errorBody(error, requestId), requestId);
    }
    const message = error instanceof Error ? error.message : "Unexpected failure.";
    const wrapped = new AppError("internal_error", message);
    return jsonResponse(config2, request.origin, 500, errorBody(wrapped, requestId), requestId);
  }
}
function matchRoute(request) {
  const path = request.path.replace(/\/+$/, "") || "/";
  if (path.endsWith("/health")) {
    return request.method === "GET" ? { name: "health" } : methodNotAllowed("GET");
  }
  if (path.endsWith("/status")) {
    return request.method === "GET" ? { name: "status" } : methodNotAllowed("GET");
  }
  const actionMatch = path.match(/\/actions\/([^/]+)\/(confirm|reject)$/);
  if (actionMatch) {
    const method = request.method === "POST";
    if (!method) return methodNotAllowed("POST");
    return {
      name: actionMatch[2] === "confirm" ? "confirm" : "reject",
      actionId: actionMatch[1]
    };
  }
  if (path.endsWith("/transcribe")) {
    return request.method === "POST" ? { name: "transcribe" } : methodNotAllowed("POST");
  }
  if (path.endsWith("/chat")) {
    return request.method === "POST" ? { name: "chat" } : methodNotAllowed("POST");
  }
  return { name: "not_found" };
}
function methodNotAllowed(allowed) {
  throw new AppError("method_not_allowed", `Use ${allowed} for this endpoint.`, { allowed });
}
function health() {
  return { status: "ok" };
}
async function status(request, deps, requestId) {
  await requireUser(request, deps);
  return jsonResponse(
    deps.config,
    request.origin,
    200,
    {
      status: "ok",
      provider: deps.config.provider,
      model: deps.config.model,
      configured: deps.provider !== null,
      context_enabled: deps.config.contextEnabled,
      daily_request_limit: deps.config.dailyRequestLimit,
      max_input_chars: deps.config.maxInputChars,
      transcription: {
        configured: deps.transcriber !== null,
        provider: deps.config.transcribeProvider,
        model: deps.config.transcribeModel,
        max_bytes: deps.config.transcribeMaxBytes,
        max_seconds: deps.config.transcribeMaxSeconds,
        daily_request_limit: deps.config.transcribeDailyRequests,
        daily_second_limit: deps.config.transcribeDailySeconds,
        accepted_types: ACCEPTED_AUDIO_TYPES
      }
    },
    requestId
  );
}
async function requireUser(request, deps) {
  const token = bearerToken(request.authorization);
  if (token === null) {
    throw new AppError("unauthorized", "Send the Supabase access token as a Bearer token.");
  }
  const identity = await deps.auth.verify(token);
  if (identity === null) {
    throw new AppError("unauthorized", "That access token is not valid or has expired.");
  }
  return identity.userId;
}
function readJson(request) {
  if (request.body === null || request.body.trim().length === 0) {
    throw new AppError("invalid_request", "A JSON body is required.");
  }
  let parsed;
  try {
    parsed = JSON.parse(request.body);
  } catch {
    throw new AppError("invalid_request", "The body is not valid JSON.");
  }
  if (!isRecord(parsed)) {
    throw new AppError("invalid_request", "The body must be a JSON object.");
  }
  return parsed;
}
function readLocale(body) {
  const raw = body.locale;
  if (raw === void 0 || raw === null || raw === "") return null;
  if (raw !== "ar" && raw !== "en") {
    throw new AppError("invalid_request", 'locale must be "ar" or "en".', { field: "locale" });
  }
  return raw;
}
async function chat(request, deps, requestId) {
  const { config: config2, db: db2 } = deps;
  const userId = await requireUser(request, deps);
  const body = readJson(request);
  const rawMessage = body.message;
  if (typeof rawMessage !== "string" || rawMessage.trim().length === 0) {
    throw new AppError("invalid_request", "message is required.");
  }
  const message = rawMessage.trim();
  if (message.length > config2.maxInputChars) {
    throw new AppError(
      "payload_too_large",
      `message must be at most ${config2.maxInputChars} characters.`,
      { max_input_chars: config2.maxInputChars, received: message.length }
    );
  }
  const requestedLocale = readLocale(body);
  const requestedConversationId = typeof body.conversation_id === "string" && body.conversation_id.length > 0 ? body.conversation_id : null;
  if (deps.provider === null) {
    throw new AppError(
      "provider_not_configured",
      "MADAR AI is not configured on this server yet. No provider key is set."
    );
  }
  const quota = await db2.reserveQuota(userId, config2.dailyRequestLimit);
  if (!quota.allowed) {
    throw new AppError(
      "quota_exceeded",
      "The daily MADAR AI limit for this account is used up. It resets at midnight UTC.",
      { used: quota.used, limit: quota.limit }
    );
  }
  let conversation;
  if (requestedConversationId !== null) {
    const existing = await db2.getConversation(userId, requestedConversationId);
    if (existing === null) {
      throw new AppError("not_found", "No conversation with that id belongs to this user.");
    }
    conversation = existing;
  } else {
    conversation = await db2.createConversation(userId);
  }
  const history = await db2.listRecentMessages(conversation.id, config2.maxHistoryMessages);
  const profile = await db2.getProfile(userId);
  const language = requestedLocale ?? profile?.preferredLanguage ?? "ar";
  const today = deps.now().toISOString().slice(0, 10);
  const contextAllowed = config2.contextEnabled && profile?.aiDataSharingConsent === true;
  const context = contextAllowed ? await db2.loadContext(userId, today) : emptyContext(today, language);
  const system = contextAllowed ? `${systemPrompt(language, today, requestedLocale !== null)}

Context from the user's MADAR data:
${contextBlock(context)}` : `${systemPrompt(language, today, requestedLocale !== null)}

You cannot see the user's stored tasks, goals, notes, ideas or projects in this session, because they have not turned on AI data sharing. Do not pretend you can.`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config2.requestTimeoutMs);
  let completion;
  try {
    completion = await deps.provider.complete({
      system,
      input: transcript(history.map((turn) => ({ role: turn.role, content: turn.content })), message),
      maxOutputTokens: config2.maxOutputTokens,
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(timer);
    await db2.settleUsage(userId, null, null, true);
    if (error instanceof ProviderError) {
      if (error.status === 429) {
        throw new AppError(
          "provider_unavailable",
          "The AI provider is rate limiting this server right now. Try again in a minute."
        );
      }
      throw new AppError("provider_error", error.message, { provider_status: error.status });
    }
    const aborted = error instanceof Error && error.name === "AbortError";
    throw new AppError(
      "provider_unavailable",
      aborted ? "The AI provider did not answer in time." : "The AI provider could not be reached."
    );
  } finally {
    clearTimeout(timer);
  }
  const parsed = parseReply(completion.text);
  const userMessage = await db2.insertMessage({
    conversationId: conversation.id,
    userId,
    role: "user",
    content: message,
    model: null,
    provider: null,
    tokensIn: null,
    tokensOut: null
  });
  const assistantMessage = await db2.insertMessage({
    conversationId: conversation.id,
    userId,
    role: "assistant",
    // The column caps content at 20000 characters; a runaway reply must not
    // turn into a 500 after the provider already charged for it.
    content: parsed.reply.slice(0, 2e4),
    model: completion.model,
    provider: deps.config.provider,
    tokensIn: completion.tokensIn,
    tokensOut: completion.tokensOut
  });
  let action = null;
  const warnings = [];
  if (parsed.action !== null) {
    const validated = validateAction(parsed.action);
    if (validated.ok) {
      action = validated.action;
      const hint = await taskTitleHint(db2, userId, action);
      action = applyTitleHint(action, hint);
      action = await withRescheduleDetails(db2, userId, action);
    } else {
      warnings.push({ code: "invalid_action", issues: validated.issues });
    }
  }
  let actionRow = null;
  if (action !== null) {
    const inserted = await db2.insertAction({
      userId,
      conversationId: conversation.id,
      sourceMessageId: assistantMessage.id,
      type: action.type,
      payload: action.payload,
      summary: action.summary,
      expiresInSeconds: ACTION_EXPIRY_SECONDS
    });
    actionRow = {
      id: inserted.id,
      type: inserted.type,
      summary: inserted.summary,
      payload: inserted.payload,
      status: inserted.status,
      expires_at: inserted.expires_at
    };
  }
  await db2.settleUsage(userId, completion.tokensIn, completion.tokensOut, false);
  return jsonResponse(
    config2,
    request.origin,
    200,
    {
      conversation_id: conversation.id,
      message: {
        id: assistantMessage.id,
        role: "assistant",
        content: assistantMessage.content,
        created_at: assistantMessage.created_at
      },
      user_message_id: userMessage.id,
      action: actionRow,
      usage: { day: today, used: quota.used, limit: quota.limit },
      context_included: contextAllowed,
      language,
      ...warnings.length > 0 ? { warnings } : {}
    },
    requestId
  );
}
async function taskTitleHint(db2, userId, action) {
  if (action.type !== "update_task" && action.type !== "complete_task") return null;
  const taskId = action.payload.task_id;
  if (typeof taskId !== "string") return null;
  return await db2.findTaskTitle(userId, taskId);
}
async function withRescheduleDetails(db2, userId, action) {
  if (action.type !== "reschedule_tasks") return action;
  const changes = Array.isArray(action.payload.changes) ? action.payload.changes : [];
  const ids = changes.map((change) => change && typeof change === "object" ? String(change.task_id ?? "") : "").filter((id) => id.length > 0);
  if (ids.length === 0) return action;
  const summaries = await db2.findTaskSummaries(userId, ids);
  return applyRescheduleDetails(action, summaries);
}
async function confirm(request, deps, requestId, actionId) {
  const userId = await requireUser(request, deps);
  const result = await deps.db.applyAction(actionId, userId);
  if (result.ok !== true) {
    throw actionResultError(result);
  }
  return jsonResponse(
    deps.config,
    request.origin,
    200,
    {
      action_id: result.action_id ?? actionId,
      action_type: result.action_type ?? null,
      result: result.result ?? null
    },
    requestId
  );
}
async function reject(request, deps, requestId, actionId) {
  const userId = await requireUser(request, deps);
  const outcome = await deps.db.rejectAction(userId, actionId);
  if (outcome === "not_found") {
    throw new AppError("action_not_found", "That AI proposal does not exist for this user.");
  }
  if (outcome === "not_pending") {
    throw new AppError("action_already_resolved", "That AI proposal was already resolved.");
  }
  return jsonResponse(
    deps.config,
    request.origin,
    200,
    { action_id: actionId, status: "rejected" },
    requestId
  );
}
async function transcribe(request, deps, requestId) {
  const { config: config2, db: db2 } = deps;
  const userId = await requireUser(request, deps);
  const profile = await db2.getProfile(userId);
  if (profile?.voiceConsent !== true) {
    throw new AppError(
      "consent_required",
      "Voice input needs the user's consent on their profile before a recording is sent.",
      { field: "voice_consent" }
    );
  }
  if (!deps.transcriber) {
    throw new AppError(
      "transcription_not_configured",
      "Voice input is not configured on this server yet. No speech provider key is set."
    );
  }
  const mimeType = normaliseAudioType(request.contentType);
  if (mimeType === null) {
    throw new AppError(
      "unsupported_audio_type",
      "Send the recording itself as the request body, with an audio Content-Type.",
      { accepted: ACCEPTED_AUDIO_TYPES, received: request.contentType ?? null }
    );
  }
  const audio = request.rawBody ?? null;
  if (audio === null || audio.length === 0) {
    throw new AppError("invalid_request", "The request body must be the recording itself.");
  }
  if (audio.length > config2.transcribeMaxBytes) {
    throw new AppError(
      "payload_too_large",
      `The recording must be at most ${config2.transcribeMaxBytes} bytes.`,
      { max_bytes: config2.transcribeMaxBytes, received: audio.length }
    );
  }
  const locale = request.locale === "ar" || request.locale === "en" ? request.locale : null;
  const quota = await db2.reserveTranscriptionQuota(
    userId,
    config2.transcribeDailyRequests,
    config2.transcribeDailySeconds,
    config2.transcribeMaxSeconds
  );
  if (!quota.allowed) {
    throw new AppError(
      "quota_exceeded",
      "The daily voice input allowance for this account is used up. It resets at midnight UTC.",
      {
        used_requests: quota.usedRequests,
        request_limit: quota.requestLimit,
        used_seconds: quota.usedSeconds,
        second_limit: quota.secondLimit
      }
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config2.requestTimeoutMs);
  let result;
  try {
    result = await deps.transcriber.transcribe({
      audio,
      mimeType,
      languageHint: config2.transcribeLanguageHint ? locale : null,
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(timer);
    await db2.settleTranscriptionUsage(userId, config2.transcribeMaxSeconds, 0);
    if (error instanceof ProviderError) {
      throw new AppError("provider_unavailable", error.message, { provider_status: error.status });
    }
    throw new AppError("provider_unavailable", "The speech provider could not be reached.");
  }
  clearTimeout(timer);
  const seconds = result.durationSeconds;
  await db2.settleTranscriptionUsage(userId, config2.transcribeMaxSeconds, seconds ?? 0);
  if (result.text.length === 0) {
    throw new AppError(
      "transcription_empty",
      "No speech was recognised in that recording. Try again, closer to the microphone.",
      { duration_seconds: seconds }
    );
  }
  return jsonResponse(
    config2,
    request.origin,
    200,
    {
      text: result.text,
      language: result.language,
      duration_seconds: seconds,
      provider: result.provider,
      model: result.model,
      usage: {
        requests_used: quota.usedRequests,
        request_limit: quota.requestLimit,
        seconds_limit: quota.secondLimit
      },
      next: "Send this text to POST /ai/chat as the message."
    },
    requestId
  );
}

// lib/store_supabase.ts
import { createClient } from "npm:@supabase/supabase-js@2";
function serviceClient(url, serviceKey2) {
  return createClient(url, serviceKey2, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
var SupabaseDb = class {
  client;
  constructor(client2) {
    this.client = client2;
  }
  async getProfile(userId) {
    const { data, error } = await this.client.from("profiles").select("id, preferred_language, ai_data_sharing_consent, voice_consent").eq("id", userId).maybeSingle();
    if (error) throw new Error(`profiles read failed: ${error.message}`);
    if (!data) return null;
    return {
      id: String(data.id),
      preferredLanguage: String(data.preferred_language ?? "ar"),
      aiDataSharingConsent: data.ai_data_sharing_consent === true,
      voiceConsent: data.voice_consent === true
    };
  }
  async getConversation(userId, conversationId) {
    const { data, error } = await this.client.from("ai_conversations").select("id, title").eq("id", conversationId).eq("user_id", userId).maybeSingle();
    if (error) throw new Error(`conversation read failed: ${error.message}`);
    if (!data) return null;
    return { id: String(data.id), title: String(data.title ?? "") };
  }
  async createConversation(userId) {
    const { data, error } = await this.client.from("ai_conversations").insert({ user_id: userId }).select("id, title").single();
    if (error) throw new Error(`conversation create failed: ${error.message}`);
    return { id: String(data.id), title: String(data.title ?? "") };
  }
  async listRecentMessages(conversationId, limit) {
    if (limit <= 0) return [];
    const { data, error } = await this.client.from("ai_messages").select("id, role, content, created_at").eq("conversation_id", conversationId).in("role", ["user", "assistant"]).order("created_at", { ascending: false }).limit(limit);
    if (error) throw new Error(`messages read failed: ${error.message}`);
    return (data ?? []).map((row) => ({
      id: String(row.id),
      role: row.role,
      content: String(row.content ?? ""),
      created_at: String(row.created_at)
    })).reverse();
  }
  async insertMessage(message) {
    const { data, error } = await this.client.from("ai_messages").insert({
      conversation_id: message.conversationId,
      user_id: message.userId,
      role: message.role,
      content: message.content,
      model: message.model,
      provider: message.provider,
      tokens_in: message.tokensIn,
      tokens_out: message.tokensOut
    }).select("id, role, content, created_at").single();
    if (error) throw new Error(`message insert failed: ${error.message}`);
    return {
      id: String(data.id),
      role: data.role,
      content: String(data.content ?? ""),
      created_at: String(data.created_at)
    };
  }
  async insertAction(action) {
    const expiresAt = new Date(Date.now() + action.expiresInSeconds * 1e3).toISOString();
    const { data, error } = await this.client.from("ai_actions").insert({
      user_id: action.userId,
      conversation_id: action.conversationId,
      source_message_id: action.sourceMessageId,
      action_type: action.type,
      payload: action.payload,
      summary: action.summary,
      expires_at: expiresAt
    }).select("id, action_type, summary, payload, status, expires_at").single();
    if (error) throw new Error(`action insert failed: ${error.message}`);
    return {
      id: String(data.id),
      type: String(data.action_type),
      summary: String(data.summary),
      payload: data.payload ?? {},
      status: String(data.status),
      expires_at: String(data.expires_at)
    };
  }
  async rejectAction(userId, actionId) {
    const { data, error } = await this.client.from("ai_actions").update({ status: "rejected", resolved_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", actionId).eq("user_id", userId).eq("status", "pending").select("id");
    if (error) throw new Error(`action reject failed: ${error.message}`);
    if ((data ?? []).length > 0) return "rejected";
    const { data: existing, error: readError } = await this.client.from("ai_actions").select("id, status").eq("id", actionId).eq("user_id", userId).maybeSingle();
    if (readError) throw new Error(`action read failed: ${readError.message}`);
    if (!existing) return "not_found";
    return "not_pending";
  }
  async applyAction(actionId, userId) {
    const { data, error } = await this.client.rpc("apply_ai_action", {
      p_action_id: actionId,
      p_user_id: userId
    });
    if (error) throw new Error(`apply_ai_action failed: ${error.message}`);
    return data ?? { ok: false, error: "internal_error" };
  }
  async reserveQuota(userId, limit) {
    const { data, error } = await this.client.rpc("consume_ai_quota", {
      p_user_id: userId,
      p_daily_limit: limit
    });
    if (error) throw new Error(`consume_ai_quota failed: ${error.message}`);
    const row = data ?? {};
    return {
      allowed: row.allowed === true,
      used: Number(row.used ?? 0),
      limit: Number(row.limit ?? limit)
    };
  }
  async reserveTranscriptionQuota(userId, requestLimit, secondLimit, reserveSeconds) {
    const { data, error } = await this.client.rpc("consume_transcription_quota", {
      p_user_id: userId,
      p_request_limit: requestLimit,
      p_second_limit: secondLimit,
      p_reserve_seconds: reserveSeconds
    });
    if (error) throw new Error(`consume_transcription_quota failed: ${error.message}`);
    const row = data ?? {};
    return {
      allowed: row.allowed === true,
      usedRequests: Number(row.used_requests ?? 0),
      requestLimit: Number(row.request_limit ?? requestLimit),
      usedSeconds: Number(row.used_seconds ?? 0),
      secondLimit: Number(row.second_limit ?? secondLimit)
    };
  }
  async settleTranscriptionUsage(userId, reservedSeconds, actualSeconds) {
    const { error } = await this.client.rpc("settle_transcription_usage", {
      p_user_id: userId,
      p_reserved_seconds: reservedSeconds,
      p_actual_seconds: actualSeconds
    });
    if (error) throw new Error(`settle_transcription_usage failed: ${error.message}`);
  }
  async settleUsage(userId, tokensIn, tokensOut, refund) {
    const { error } = await this.client.rpc("settle_ai_usage", {
      p_user_id: userId,
      p_tokens_in: tokensIn ?? 0,
      p_tokens_out: tokensOut ?? 0,
      p_refund_request: refund
    });
    if (error) throw new Error(`settle_ai_usage failed: ${error.message}`);
  }
  async loadContext(userId, today) {
    const [tasks, goals, projects, ideas] = await Promise.all([
      this.client.from("tasks").select("id, title, status, priority, due_date, project_id").eq("user_id", userId).is("deleted_at", null).neq("status", "archived").order("due_date", { ascending: true, nullsFirst: false }).limit(20),
      this.client.from("goals").select("id, title").eq("user_id", userId).neq("status", "archived").limit(10),
      this.client.from("projects").select("id, title").eq("user_id", userId).neq("status", "archived").limit(10),
      this.client.from("ideas").select("id, title").eq("user_id", userId).neq("status", "archived").limit(10)
    ]);
    for (const result of [tasks, goals, projects, ideas]) {
      if (result.error) throw new Error(`context read failed: ${result.error.message}`);
    }
    const taskRows = tasks.data ?? [];
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const open = taskRows.filter((row) => row.status !== "done");
    const done = taskRows.filter((row) => row.status === "done");
    const overdue = open.filter((row) => typeof row.due_date === "string" && row.due_date < nowIso);
    const map = (rows) => (rows ?? []).map((row) => ({
      id: String(row.id),
      title: String(row.title ?? "")
    }));
    return {
      taskCounts: { open: open.length, done: done.length, overdue: overdue.length },
      tasks: taskRows.map((row) => ({
        id: String(row.id),
        title: String(row.title ?? ""),
        status: String(row.status ?? "todo"),
        priority: String(row.priority ?? "medium"),
        due_date: typeof row.due_date === "string" ? row.due_date : null,
        project_id: typeof row.project_id === "string" ? row.project_id : null
      })),
      goals: map(goals.data),
      projects: map(projects.data),
      ideas: map(ideas.data),
      today,
      language: "ar"
    };
  }
  async findTaskSummaries(userId, taskIds) {
    if (taskIds.length === 0) return [];
    const { data, error } = await this.client.from("tasks").select("id,title,due_date,updated_at").in("id", taskIds).eq("user_id", userId).is("deleted_at", null);
    if (error) throw new Error(`task read failed: ${error.message}`);
    return (data ?? []).map((row) => ({
      id: String(row.id),
      title: String(row.title ?? ""),
      due_date: row.due_date === null || row.due_date === void 0 ? null : String(row.due_date),
      updated_at: String(row.updated_at)
    }));
  }
  async findTaskTitle(userId, taskId) {
    const { data, error } = await this.client.from("tasks").select("title").eq("id", taskId).eq("user_id", userId).maybeSingle();
    if (error) throw new Error(`task read failed: ${error.message}`);
    return data ? String(data.title ?? "") : null;
  }
};
var SupabaseAuth = class {
  client;
  constructor(client2) {
    this.client = client2;
  }
  async verify(token) {
    const { data, error } = await this.client.auth.getUser(token);
    if (error || !data.user) return null;
    return { userId: data.user.id };
  }
};

// index.ts
var config = readConfig((key) => Deno.env.get(key));
var supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
var serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
if (supabaseUrl === "" || serviceKey === "") {
  console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set for the ai function");
}
var client = serviceClient(supabaseUrl, serviceKey);
var db = new SupabaseDb(client);
var auth = new SupabaseAuth(client);
var provider = createProvider(config);
var transcriber = createTranscriber(config);
Deno.serve(async (request) => {
  const url = new URL(request.url);
  const bytes = request.method === "POST" ? new Uint8Array(await request.arrayBuffer()) : new Uint8Array();
  const contentType = request.headers.get("content-type");
  const isAudio = (contentType ?? "").toLowerCase().startsWith("audio/");
  const input = {
    method: request.method,
    path: url.pathname,
    authorization: request.headers.get("authorization"),
    origin: request.headers.get("origin"),
    body: isAudio || bytes.length === 0 ? null : new TextDecoder().decode(bytes),
    rawBody: bytes.length === 0 ? null : bytes,
    contentType,
    locale: request.headers.get("x-madar-locale")
  };
  const output = await handle(input, { config, db, auth, provider, transcriber, now: () => /* @__PURE__ */ new Date() });
  return new Response(output.status === 204 ? null : output.body, {
    status: output.status,
    headers: output.headers
  });
});
