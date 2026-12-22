"""Runs generations in the background and picks unfinished ones back up after a restart."""

from __future__ import annotations

import asyncio
import logging
import math
import time
from pathlib import Path

from .analysis import analyse
from .db import Database
from .generation import GenerationError

log = logging.getLogger(__name__)

# Typical seconds inside the AI model, measured on real runs of the standard setting.
TYPICAL_SECONDS = {"draft": 22, "standard": 38, "high": 75}
# TRELLIS.2 works through these in order. fal.ai doesn't report which one it's on, so the
# split between them is an estimate and the API marks it as one.
BUILD_STAGES = [
    (0.10, "cutout", "Cutting the car out of the photo"),
    (0.35, "shape", "Working out its shape, including the sides you can't see"),
    (0.62, "detail", "Sculpting panels, glass and wheels"),
    (0.86, "surface", "Painting on colour and material"),
    (1.01, "unwrap", "Flattening the surface so vinyl can go on"),
]


class Progress:
    """Percent and stage for one job. Only the AI build itself is estimated."""

    def __init__(self, quality: str):
        self.typical = TYPICAL_SECONDS[quality]
        self.stage, self.label = "sending", "Sending the photo to the AI model"
        self.percent = 2.0
        self.building_since: float | None = None

    def on_status(self, body: dict) -> None:
        if body.get("status") == "IN_QUEUE":
            ahead = body.get("queue_position") or 0
            self.stage, self.percent = "queue", 4.0
            self.label = f"Waiting for a free GPU, {ahead} ahead of you" if ahead else "Starting a GPU"
        elif body.get("status") == "IN_PROGRESS" and self.building_since is None:
            self.building_since = time.monotonic()

    def on_download(self, fraction: float) -> None:
        self.building_since = None
        self.stage, self.label = "download", "Collecting the finished model"
        self.percent = 86 + 9 * fraction

    def measuring(self) -> None:
        self.building_since = None
        self.stage, self.label = "measure", "Straightening it up and finding the wheels"
        self.percent = 96.0

    def snapshot(self) -> dict:
        stage, label, percent = self.stage, self.label, self.percent
        estimated = self.building_since is not None
        if estimated:
            ratio = (time.monotonic() - self.building_since) / self.typical
            # Eases towards the end of its range, so a slow build creeps on and never sticks.
            done = min(ratio * 0.9, 0.9) if ratio < 1 else 1 - 0.1 * math.exp(1 - ratio)
            percent = 6 + 80 * done
            stage, label = next((s, t) for limit, s, t in BUILD_STAGES if done < limit)
        return {
            "stage": stage, "label": label, "percent": round(percent, 1), "estimated": estimated,
        }  # fmt: skip


class JobRunner:
    def __init__(self, db: Database, cars_dir: Path, generator):
        self.db = db
        self.cars_dir = cars_dir
        self.generator = generator
        self.tasks: dict[str, asyncio.Task] = {}
        self.progress: dict[str, Progress] = {}

    @property
    def available(self) -> bool:
        return self.generator is not None

    def start(self, car_id: str) -> None:
        if car_id in self.tasks:
            return
        task = asyncio.create_task(self._run(car_id), name=f"car-{car_id}")
        self.tasks[car_id] = task
        task.add_done_callback(lambda _: self._forget(car_id))

    def _forget(self, car_id: str) -> None:
        self.tasks.pop(car_id, None)
        self.progress.pop(car_id, None)

    def cancel(self, car_id: str) -> None:
        if task := self.tasks.get(car_id):
            task.cancel()

    async def resume(self) -> None:
        rows = await self.db.query(
            "SELECT * FROM cars WHERE status IN ('queued','generating','processing')"
        )
        for car in rows:
            # Without a remote handle we can't tell whether the job was billed, so don't resubmit.
            has_work = car["remote"] or (self.cars_dir / car["id"] / "model.glb").exists()
            if has_work and self.available:
                self.start(car["id"])
            else:
                await self.db.update(
                    car["id"], status="failed", error="The server restarted mid-way. Try again."
                )

    async def close(self) -> None:
        tasks = list(self.tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self.available:
            await self.generator.close()

    async def _run(self, car_id: str) -> None:
        try:
            await self._build(car_id)
        except GenerationError as exc:
            await self.db.update(car_id, status="failed", error=str(exc), remote=None)
        except Exception:
            log.exception("car %s failed", car_id)
            await self.db.update(
                car_id,
                status="failed",
                error="The model came back damaged. Try again, or use another photo.",
                remote=None,
            )

    async def _build(self, car_id: str) -> None:
        folder = self.cars_dir / car_id
        model = folder / "model.glb"
        car = await self.db.get(car_id)
        if car is None:
            return
        progress = self.progress[car_id] = Progress(car["quality"])
        if not model.exists():
            remote = car["remote"]
            if not remote:
                remote = await self.generator.submit(folder / "photo.jpg", car["quality"])
                await self.db.update(car_id, status="generating", remote=remote)
            url = await self.generator.wait(remote, progress.on_status)
            await self.db.update(car_id, status="processing")
            await self.generator.download(url, model, progress.on_download)
        progress.measuring()
        meta = await asyncio.to_thread(analyse, model)
        await self.db.update(car_id, status="ready", meta=meta, remote=None, error=None)
