import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { TASK_STATUSES, Task, TaskStatus } from "./types";

const dbPath = process.env.DB_PATH || "./data/openclaw.db";
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
export const db = new Database(dbPath);

db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('${TASK_STATUSES.join("','")}')),
  input_payload TEXT NOT NULL,
  result_payload TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  hermes_job_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_deadline ON tasks(deadline_at);
`);

const toTask = db.prepare("SELECT * FROM tasks WHERE id = ?");

export function createTask(task: Task): Task {
  const insert = db.prepare(`
    INSERT INTO tasks (id, status, input_payload, result_payload, error_message, created_at, updated_at, deadline_at, hermes_job_id)
    VALUES (@id, @status, @input_payload, @result_payload, @error_message, @created_at, @updated_at, @deadline_at, @hermes_job_id)
  `);
  insert.run(task);
  return task;
}

export function getTaskById(taskId: string): Task | undefined {
  return toTask.get(taskId) as Task | undefined;
}

export function updateTaskStatus(taskId: string, status: TaskStatus, updates?: Partial<Task>): void {
  const fields = ["status = @status", "updated_at = @updated_at"];
  const params: Record<string, unknown> = {
    id: taskId,
    status,
    updated_at: new Date().toISOString()
  };

  if (updates?.result_payload !== undefined) {
    fields.push("result_payload = @result_payload");
    params.result_payload = updates.result_payload;
  }
  if (updates?.error_message !== undefined) {
    fields.push("error_message = @error_message");
    params.error_message = updates.error_message;
  }
  if (updates?.hermes_job_id !== undefined) {
    fields.push("hermes_job_id = @hermes_job_id");
    params.hermes_job_id = updates.hermes_job_id;
  }

  db.prepare(`UPDATE tasks SET ${fields.join(", ")} WHERE id = @id`).run(params);
}

export function getExpiredPending(nowIso: string): Task[] {
  return db
    .prepare(
      "SELECT * FROM tasks WHERE status IN ('queued', 'running') AND deadline_at <= ?"
    )
    .all(nowIso) as Task[];
}
