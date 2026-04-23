import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { v4 as uuidv4 } from "uuid";
import { createTask, getTaskById, updateTaskStatus } from "./db";
import { dispatchToHermes, cancelInHermes } from "./hermesClient";
import { startTimeoutManager } from "./timeoutManager";
import { TASK_STATUSES, TaskStatus } from "./types";
import { verifyBodySignature } from "./security";

const app = express();
const port = Number(process.env.PORT || 3000);
const timeoutSeconds = Number(process.env.TASK_TIMEOUT_SECONDS || 120);
const callbackSecret = process.env.CALLBACK_SECRET || "change-me";
const publicBaseUrl = process.env.OPENCLAW_PUBLIC_BASE_URL || `http://localhost:${port}`;

app.use(helmet());
app.use(rateLimit({
  windowMs: 60_000,
  max: 120
}));
app.post("/callback", express.text({ type: "application/json" }), (req, res) => {
  const rawBody = req.body;
  const signature = req.header("X-Signature");

  if (typeof rawBody !== "string" || !verifyBodySignature(rawBody, signature, callbackSecret)) {
    return res.status(401).json({ error: "Invalid callback signature" });
  }

  const payload = JSON.parse(rawBody) as {
    task_id: string;
    status: TaskStatus;
    result?: unknown;
    error?: string;
  };

  if (!TASK_STATUSES.includes(payload.status)) {
    return res.status(400).json({ error: "Unknown status" });
  }

  const task = getTaskById(payload.task_id);
  if (!task) {
    return res.status(404).json({ error: "Task not found" });
  }

  if (["done", "error", "timeout", "cancelled"].includes(task.status)) {
    return res.status(200).json({ accepted: true, ignored: true });
  }

  updateTaskStatus(payload.task_id, payload.status, {
    result_payload: payload.result !== undefined ? JSON.stringify(payload.result) : undefined,
    error_message: payload.error
  });

  return res.json({ accepted: true });
});

app.use(express.json({ limit: "256kb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "openclaw_plugin" });
});

app.post("/api/tasks", async (req, res) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ error: "Invalid request body" });
  }

  const taskId = uuidv4();
  const now = new Date();
  const task = createTask({
    id: taskId,
    status: "queued",
    input_payload: JSON.stringify(req.body),
    result_payload: null,
    error_message: null,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    deadline_at: new Date(now.getTime() + timeoutSeconds * 1000).toISOString(),
    hermes_job_id: null
  });

  res.status(202).json({ task_id: task.id, status: task.status });

  try {
    const callbackUrl = `${publicBaseUrl}/callback`;
    const jobId = await dispatchToHermes(task.id, req.body, callbackUrl);
    updateTaskStatus(task.id, "running", { hermes_job_id: jobId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown dispatch error";
    updateTaskStatus(task.id, "error", { error_message: `Dispatch failed: ${message}` });
  }
});

app.get("/api/tasks/:task_id", (req, res) => {
  const task = getTaskById(req.params.task_id);
  if (!task) {
    return res.status(404).json({ error: "Task not found" });
  }

  return res.json({
    task_id: task.id,
    status: task.status,
    input: JSON.parse(task.input_payload),
    result: task.result_payload ? JSON.parse(task.result_payload) : null,
    error: task.error_message,
    created_at: task.created_at,
    updated_at: task.updated_at
  });
});

app.post("/api/tasks/:task_id/cancel", async (req, res) => {
  const taskId = req.params.task_id;
  const task = getTaskById(taskId);
  if (!task) {
    return res.status(404).json({ error: "Task not found" });
  }

  if (["done", "error", "timeout", "cancelled"].includes(task.status)) {
    return res.status(409).json({ error: `Task in terminal state: ${task.status}` });
  }

  updateTaskStatus(taskId, "cancelled", { error_message: "Cancelled by client" });

  try {
    await cancelInHermes(taskId);
  } catch {
    // cancellation toward Hermes is best-effort
  }

  return res.json({ task_id: taskId, status: "cancelled" });
});


app.listen(port, () => {
  startTimeoutManager();
  console.log(`openclaw_plugin listening on :${port}`);
});
