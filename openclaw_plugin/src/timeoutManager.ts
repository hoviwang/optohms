import { cancelInHermes } from "./hermesClient";
import { getExpiredPending, updateTaskStatus } from "./db";

export function startTimeoutManager(intervalMs = 5000): void {
  setInterval(async () => {
    const now = new Date().toISOString();
    const expiredTasks = getExpiredPending(now);

    for (const task of expiredTasks) {
      updateTaskStatus(task.id, "timeout", { error_message: "Task timed out in OpenClaw" });
      try {
        await cancelInHermes(task.id);
      } catch {
        // Timeout marking is authoritative locally; cancellation is best-effort.
      }
    }
  }, intervalMs);
}
