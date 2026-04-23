import asyncio
import hashlib
import hmac
import json
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Literal

import aiosqlite
import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field

load_dotenv()

DB_PATH = os.getenv("HERMES_DB_PATH", "./data/hermes.db")
CALLBACK_SECRET = os.getenv("CALLBACK_SECRET", "change-me")
SHARED_SECRET = os.getenv("SHARED_SECRET", "change-me")

TERMINAL_STATES = {"done", "partial", "error", "timeout", "cancelled"}


class ExecuteRequest(BaseModel):
  task_id: str = Field(min_length=3)
  payload: dict[str, Any]
  callback_url: str


class CancelRequest(BaseModel):
  reason: str | None = None


def utc_now() -> str:
  return datetime.now(timezone.utc).isoformat()


def sign_body(body: str, secret: str) -> str:
  return hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()


def verify_signature(body: str, signature: str | None, secret: str) -> bool:
  if not signature:
    return False
  expected = sign_body(body, secret)
  return hmac.compare_digest(expected, signature)


async def init_db() -> None:
  os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
  async with aiosqlite.connect(DB_PATH) as db:
    await db.executescript(
      """
      CREATE TABLE IF NOT EXISTS jobs (
        task_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        payload TEXT NOT NULL,
        callback_url TEXT NOT NULL,
        result_payload TEXT,
        error_message TEXT,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      """
    )
    await db.commit()


async def upsert_job(task_id: str, status: str, payload: dict[str, Any], callback_url: str) -> None:
  now = utc_now()
  async with aiosqlite.connect(DB_PATH) as db:
    await db.execute(
      """
      INSERT INTO jobs(task_id, status, payload, callback_url, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id)
      DO UPDATE SET status=excluded.status, payload=excluded.payload, callback_url=excluded.callback_url, updated_at=excluded.updated_at
      """,
      (task_id, status, json.dumps(payload), callback_url, now, now),
    )
    await db.commit()


async def update_job(task_id: str, status: str, result: Any | None = None, error: str | None = None) -> None:
  now = utc_now()
  async with aiosqlite.connect(DB_PATH) as db:
    await db.execute(
      """
      UPDATE jobs
      SET status = ?, result_payload = ?, error_message = ?, updated_at = ?
      WHERE task_id = ?
      """,
      (status, json.dumps(result) if result is not None else None, error, now, task_id),
    )
    await db.commit()


async def mark_cancel_requested(task_id: str) -> bool:
  async with aiosqlite.connect(DB_PATH) as db:
    cursor = await db.execute("UPDATE jobs SET cancel_requested = 1, updated_at = ? WHERE task_id = ?", (utc_now(), task_id))
    await db.commit()
    return cursor.rowcount > 0


async def is_cancel_requested(task_id: str) -> bool:
  async with aiosqlite.connect(DB_PATH) as db:
    cursor = await db.execute("SELECT cancel_requested FROM jobs WHERE task_id = ?", (task_id,))
    row = await cursor.fetchone()
    return bool(row and row[0] == 1)


async def callback(callback_url: str, payload: dict[str, Any]) -> None:
  body = json.dumps(payload)
  signature = sign_body(body, CALLBACK_SECRET)
  async with httpx.AsyncClient(timeout=10.0) as client:
    await client.post(callback_url, content=body, headers={"Content-Type": "application/json", "X-Signature": signature})


async def run_job(task_id: str) -> None:
  async with aiosqlite.connect(DB_PATH) as db:
    cursor = await db.execute("SELECT payload, callback_url FROM jobs WHERE task_id = ?", (task_id,))
    row = await cursor.fetchone()

  if not row:
    return

  payload = json.loads(row[0])
  callback_url = row[1]

  try:
    await update_job(task_id, "running")

    # 模拟复杂任务拆分执行。
    stages = ["collect", "analyze", "compose"]
    partial: list[str] = []
    for stage in stages:
      await asyncio.sleep(1.5)
      if await is_cancel_requested(task_id):
        await update_job(task_id, "cancelled", error="Cancelled in Hermes")
        await callback(callback_url, {"task_id": task_id, "status": "cancelled", "error": "cancel requested"})
        return
      partial.append(f"{stage}_ok")

    # 示例：当输入参数要求时返回 partial。
    if payload.get("allow_partial"):
      result = {"summary": "partial output", "steps": partial[:2]}
      await update_job(task_id, "partial", result=result)
      await callback(callback_url, {"task_id": task_id, "status": "partial", "result": result})
      return

    result = {"summary": "job complete", "steps": partial, "echo": payload}
    await update_job(task_id, "done", result=result)
    await callback(callback_url, {"task_id": task_id, "status": "done", "result": result})
  except Exception as exc:  # noqa: BLE001
    await update_job(task_id, "error", error=str(exc))
    await callback(callback_url, {"task_id": task_id, "status": "error", "error": str(exc)})


@asynccontextmanager
async def lifespan(_app: FastAPI):
  await init_db()
  yield


app = FastAPI(title="Hermes Bridge", lifespan=lifespan)


@app.get("/health")
async def health() -> dict[str, bool | str]:
  return {"ok": True, "service": "hermes_bridge"}


@app.post("/execute")
async def execute(request: ExecuteRequest, raw_request: Request, x_signature: str | None = Header(default=None)) -> dict[str, str]:
  body = (await raw_request.body()).decode()
  if not verify_signature(body, x_signature, SHARED_SECRET):
    raise HTTPException(status_code=401, detail="Invalid signature")

  await upsert_job(request.task_id, "running", request.payload, request.callback_url)
  asyncio.create_task(run_job(request.task_id))
  return {"job_id": request.task_id, "status": "running"}


@app.post("/tasks/{task_id}/cancel")
async def cancel_task(task_id: str, request: CancelRequest, raw_request: Request, x_signature: str | None = Header(default=None)) -> dict[str, Literal["accepted"] | str]:
  body = (await raw_request.body()).decode()
  if not verify_signature(body, x_signature, SHARED_SECRET):
    raise HTTPException(status_code=401, detail="Invalid signature")

  found = await mark_cancel_requested(task_id)
  if not found:
    raise HTTPException(status_code=404, detail="Task not found")

  return {"task_id": task_id, "status": "accepted"}
