"""Runs generations in the background and picks unfinished ones back up after a restart."""

from __future__ import annotations

import asyncio
import logging
import math
import time
from pathlib import Path

from .analysis import analyse
from .cache import ModelCache, model_key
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

    def reusing(self) -> None:
        self.stage, self.label = "reuse", "This photo was built before, so its model is being reused"
        self.percent = 90.0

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
    def __init__(self, db: Database, cars_dir: Path, generator, cache: ModelCache):
        self.db = db
        self.cars_dir = cars_dir
        self.generator = generator
        self.cache = cache
        self.measuring = asyncio.Lock()  # a High model takes about 1 GB, so one at a time
        # Models being made right now: key -> (car making it, set when it's done either way)
        self.building: dict[str, tuple[str, asyncio.Event]] = {}
        self.tasks: dict[str, asyncio.Task] = {}
        self.progress: dict[str, Progress] = {}

    @property
    def available(self) -> bool:
        return self.generator is not None

    def key(self, car: dict) -> str | None:
        """What identifies this car's model in the cache. None when it can't or shouldn't be cached."""
        photo = self.cars_dir / car["id"] / "photo.jpg"
        return model_key(photo, car["quality"]) if self.cache.on and photo.is_file() else None

    def is_free(self, car: dict) -> bool:
        """True when this car's model exists already or is on its way, so building it costs nothing."""
        if (self.cars_dir / car["id"] / "model.glb").exists():
            return True
        key = self.key(car)
        return key is not None and (self.cache.has(key) or key in self.building)

    def forget_model(self, car: dict) -> None:
        if key := self.key(car):
            self.cache.drop(key)

    def _keep_existing(self, cars: list[dict]) -> None:
        for car in cars:
            model = self.cars_dir / car["id"] / "model.glb"
            if model.is_file() and (key := self.key(car)):
                self.cache.keep(key, model)

    async def keep_existing(self) -> None:
        """Cars made before there was a cache count too. Runs once, when the cache is new."""
        if any(self.cache.folder.iterdir()):
            return
        cars = await self.db.query(
            "SELECT id, quality FROM cars WHERE status='ready' AND sample=0 ORDER BY created DESC"
        )
        await asyncio.to_thread(self._keep_existing, cars)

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
            has_work = car["remote"] or self.is_free(car)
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
        model = self.cars_dir / car_id / "model.glb"
        car = await self.db.get(car_id)
        if car is None:
            return
        progress = self.progress[car_id] = Progress(car["quality"])
        key = await asyncio.to_thread(self.key, car)
        if key and key in self.building:
            # The same photo was uploaded moments ago. Follow that build instead of paying again.
            maker, done = self.building[key]
            self.progress[car_id] = self.progress.get(maker, progress)
            await done.wait()
            self.progress[car_id] = progress
            if not model.exists() and not self.cache.has(key):
                raise GenerationError("The same photo was already building, and that didn't work. Try again.")
        # No await between that check and this, or two uploads at once could both be billed.
        done = asyncio.Event()
        if key:
            self.building[key] = (car_id, done)
        try:
            if not model.exists():
                if key and await asyncio.to_thread(self.cache.take, key, model):
                    progress.reusing()
                else:
                    await self._generate(car, model, progress)
            await self._finish(car, model, progress, key)
        finally:
            if key and self.building.get(key) == (car_id, done):
                del self.building[key]
            done.set()

    async def _generate(self, car: dict, model: Path, progress: Progress) -> None:
        remote = car["remote"]
        if not remote:
            remote = await self.generator.submit(model.with_name("photo.jpg"), car["quality"])
            await self.db.update(car["id"], status="generating", remote=remote)
        url = await self.generator.wait(remote, progress.on_status)
        await self.db.update(car["id"], status="processing")
        await self.generator.download(url, model, progress.on_download)

    async def _finish(self, car: dict, model: Path, progress: Progress, key: str | None) -> None:
        if progress.stage != "reuse":
            progress.measuring()
        async with self.measuring:
            meta = await asyncio.to_thread(analyse, model)
        if key:  # only now, so a damaged model is never handed out again
            await asyncio.to_thread(self.cache.keep, key, model)
        await self.db.update(car["id"], status="ready", meta=meta, remote=None, error=None)
