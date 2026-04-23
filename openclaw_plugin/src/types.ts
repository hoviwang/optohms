export const TASK_STATUSES = [
  "queued",
  "running",
  "done",
  "partial",
  "error",
  "timeout",
  "cancelled"
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface Task {
  id: string;
  status: TaskStatus;
  input_payload: string;
  result_payload: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  deadline_at: string;
  hermes_job_id: string | null;
}
