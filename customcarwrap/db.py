"""SQLite storage. Calls are short, so each one opens its own connection in a thread."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS cars (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,          -- queued | generating | processing | ready | failed
  error TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  quality TEXT NOT NULL DEFAULT 'standard',
  remote TEXT,                   -- JSON handle of the running generation
  meta TEXT,                     -- JSON from analysis.py
  design TEXT,                   -- JSON owned by the studio
  created REAL NOT NULL,
  updated REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS cars_owner ON cars(owner, updated DESC);
CREATE TABLE IF NOT EXISTS generations (car TEXT NOT NULL, at REAL NOT NULL);
"""
JSON_COLUMNS = {"remote", "meta", "design"}
COLUMNS = {
    "id", "owner", "name", "status", "error", "sample", "quality",
    "remote", "meta", "design", "created", "updated",
}  # fmt: skip


class Database:
    def __init__(self, path: Path):
        self.path = path
        with closing(self._connect()) as con, con:
            con.execute("PRAGMA journal_mode=WAL")
            con.executescript(SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(self.path, timeout=10)
        con.row_factory = sqlite3.Row
        return con

    def _run(self, sql: str, args: tuple = ()) -> list[dict]:
        with closing(self._connect()) as con, con:
            rows = [dict(r) for r in con.execute(sql, args).fetchall()]
        for row in rows:
            for key in JSON_COLUMNS & row.keys():
                row[key] = json.loads(row[key]) if row[key] else None
        return rows

    async def query(self, sql: str, args: tuple = ()) -> list[dict]:
        return await asyncio.to_thread(self._run, sql, args)

    @staticmethod
    def _encode(values: dict[str, Any]) -> dict[str, Any]:
        unknown = values.keys() - COLUMNS
        if unknown:
            raise ValueError(f"unknown columns: {unknown}")
        return {
            k: json.dumps(v) if k in JSON_COLUMNS and v is not None else v
            for k, v in values.items()
        }

    async def insert(self, **values: Any) -> None:
        now = time.time()
        values = self._encode({"created": now, "updated": now, **values})
        names = ",".join(values)
        marks = ",".join("?" * len(values))
        await self.query(f"INSERT INTO cars ({names}) VALUES ({marks})", tuple(values.values()))

    async def update(self, car_id: str, **values: Any) -> None:
        values = self._encode({"updated": time.time(), **values})
        sets = ",".join(f"{k}=?" for k in values)
        await self.query(f"UPDATE cars SET {sets} WHERE id=?", (*values.values(), car_id))

    async def get(self, car_id: str) -> dict | None:
        rows = await self.query("SELECT * FROM cars WHERE id=?", (car_id,))
        return rows[0] if rows else None

    async def owned_by(self, owner: str) -> list[dict]:
        return await self.query(
            "SELECT * FROM cars WHERE owner=? ORDER BY updated DESC LIMIT 100", (owner,)
        )

    async def delete(self, car_id: str) -> None:
        await self.query("DELETE FROM cars WHERE id=?", (car_id,))

    def _claim(self, car_id: str, limit: int) -> bool:
        """Count and record in one write transaction, so parallel uploads can't pass the cap."""
        now = time.time()
        with closing(self._connect()) as con:
            con.isolation_level = None
            con.execute("BEGIN IMMEDIATE")
            (used,) = con.execute(
                "SELECT COUNT(*) FROM generations WHERE at > ?", (now - 86400,)
            ).fetchone()
            if used >= limit:
                con.execute("ROLLBACK")
                return False
            con.execute("INSERT INTO generations VALUES (?, ?)", (car_id, now))
            con.execute("COMMIT")
            return True

    async def claim_generation(self, car_id: str, limit: int) -> bool:
        return await asyncio.to_thread(self._claim, car_id, limit)
