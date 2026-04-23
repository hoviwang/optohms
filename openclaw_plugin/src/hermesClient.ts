import axios from "axios";
import { signBody } from "./security";

const HERMES_URL = process.env.HERMES_BRIDGE_URL || "http://hermes_bridge:8000";
const SHARED_SECRET = process.env.SHARED_SECRET || "change-me";

export async function dispatchToHermes(taskId: string, payload: unknown, callbackUrl: string): Promise<string> {
  const body = JSON.stringify({ task_id: taskId, payload, callback_url: callbackUrl });
  const signature = signBody(body, SHARED_SECRET);

  const response = await axios.post(`${HERMES_URL}/execute`, JSON.parse(body), {
    timeout: 8000,
    headers: {
      "Content-Type": "application/json",
      "X-Signature": signature
    }
  });

  return response.data.job_id;
}

export async function cancelInHermes(taskId: string): Promise<void> {
  const body = JSON.stringify({ reason: "cancelled_by_openclaw" });
  const signature = signBody(body, SHARED_SECRET);
  await axios.post(`${HERMES_URL}/tasks/${taskId}/cancel`, JSON.parse(body), {
    timeout: 5000,
    headers: {
      "Content-Type": "application/json",
      "X-Signature": signature
    }
  });
}
