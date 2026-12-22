"""JSON API used by the studio. Anyone with a car's link can read it; only its owner can write."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
import shutil
import time
from pathlib import Path

from quart import Blueprint, abort, current_app, g, jsonify, request, send_file

from . import images
from .generation import QUALITY

api = Blueprint("api", __name__, url_prefix="/api/cars")

MAX_DESIGN_BYTES = 200_000
MAX_ASSETS = 40
ASSET_NAME = re.compile(r"[0-9a-f]{24}\.webp")
# scripts/prepare_sample_car.py leaves the car facing +Z; this turns it to face +X at unit length.
SAMPLE_MODEL = Path(__file__).parent / "static/models/sample.glb"
SAMPLE_META = json.loads((Path(__file__).parent / "sample_car.json").read_text())


class Refused(Exception):
    def __init__(self, message: str, status: int = 400):
        self.message, self.status = message, status


@api.errorhandler(Refused)
async def refused(exc: Refused):
    return jsonify(error=exc.message), exc.status


@api.errorhandler(images.ImageError)
async def bad_image(exc: images.ImageError):
    return jsonify(error=str(exc)), 400


@api.before_request
async def require_same_site() -> None:
    # A custom header can't be sent cross-site without a CORS preflight, which we never allow.
    if request.method not in ("GET", "HEAD") and request.headers.get("X-CCW") != "1":
        raise Refused("Reload the page and try again.", 403)


async def find(car_id: str) -> dict:
    return await current_app.db.get(car_id) or abort(404)


async def owned(car_id: str) -> dict:
    car = await find(car_id)
    if not secrets.compare_digest(car["owner"], g.owner):
        raise Refused("Only the person who made this car can change it.", 403)
    return car


def folder(car_id: str) -> Path:
    return current_app.cars_dir / car_id


def public(car: dict) -> dict:
    here = folder(car["id"])
    progress = current_app.jobs.progress.get(car["id"])
    mine = secrets.compare_digest(car["owner"], g.owner)
    return {
        "id": car["id"],
        "name": car["name"],
        "status": car["status"],
        "error": car["error"],
        "progress": progress.snapshot() if progress else None,
        "sample": bool(car["sample"]),
        "quality": car["quality"],
        "elapsed": round(time.time() - car["created"], 1),
        "meta": car["meta"],
        "design": car["design"],
        "mine": mine,
        "photo": mine and (here / "photo.jpg").exists(),
        "mask": (here / "mask.png").exists(),
        "thumb": (here / "thumb.jpg").exists(),
        "version": int(car["updated"] * 1000),
    }


async def body_of(name: str) -> bytes:
    files = await request.files
    if name not in files:
        raise Refused("No file arrived. Choose an image and try again.")
    return files[name].read()


def clean_name(value: object, fallback: str) -> str:
    text = " ".join(str(value or "").split())[:60]
    return text or fallback


@api.post("")
async def create():
    jobs = current_app.jobs
    if not jobs.available:
        raise Refused("Add FAL_KEY to .env and restart to turn photos into 3D models.", 503)
    data = await body_of("photo")
    form = await request.form
    quality = form.get("quality", "standard")
    if quality not in QUALITY:
        raise Refused("Unknown quality setting.")
    photo = await asyncio.to_thread(images.car_photo, data)
    car_id = secrets.token_urlsafe(16)
    folder(car_id).mkdir()
    (folder(car_id) / "photo.jpg").write_bytes(photo)
    try:
        # A photo already built at this quality is reused, and doesn't count towards the limit.
        if not jobs.is_free({"id": car_id, "quality": quality}):
            await claim(car_id)
    except Refused:
        shutil.rmtree(folder(car_id), True)
        raise
    await current_app.db.insert(
        id=car_id,
        owner=g.owner,
        name=clean_name(form.get("name"), "My car"),
        status="queued",
        quality=quality,
    )
    jobs.start(car_id)
    return jsonify(public(await find(car_id))), 201


async def claim(car_id: str) -> None:
    limit = current_app.config["MAX_GENERATIONS_PER_DAY"]
    if not await current_app.db.claim_generation(car_id, limit):
        raise Refused(
            f"Today's limit of {limit} new cars is used up. Try again tomorrow, "
            "or wrap the sample car.",
            429,
        )


@api.post("/sample")
async def sample():
    car_id = secrets.token_urlsafe(16)
    folder(car_id).mkdir()
    await current_app.db.insert(
        id=car_id, owner=g.owner, name="Sample car", status="ready", sample=1, meta=SAMPLE_META
    )
    return jsonify(public(await find(car_id))), 201


@api.get("/sample/meta")
async def sample_meta():
    return jsonify(SAMPLE_META)


@api.get("/<car_id>")
async def show(car_id: str):
    return jsonify(public(await find(car_id)))


@api.post("/<car_id>/retry")
async def retry(car_id: str):
    car = await owned(car_id)
    if car["status"] != "failed" or not current_app.jobs.available:
        raise Refused("There's nothing to retry.", 409)
    # A model that already downloaded only needs analysing again, which is free.
    if not current_app.jobs.is_free(car):
        await claim(car_id)
    await current_app.db.update(
        car_id, status="queued", error=None, remote=None, created=time.time()
    )
    current_app.jobs.start(car_id)
    return jsonify(public(await find(car_id)))


@api.patch("/<car_id>")
async def rename(car_id: str):
    car = await owned(car_id)
    payload = await request.get_json(silent=True) or {}
    await current_app.db.update(car_id, name=clean_name(payload.get("name"), car["name"]))
    return jsonify(public(await find(car_id)))


@api.delete("/<car_id>")
async def remove(car_id: str):
    car = await owned(car_id)
    current_app.jobs.cancel(car_id)
    if request.args.get("model") == "1" and not car["sample"]:
        current_app.jobs.forget_model(car)
    await current_app.db.delete(car_id)
    await asyncio.to_thread(shutil.rmtree, folder(car_id), True)
    return "", 204


@api.post("/<car_id>/copy")
async def copy(car_id: str):
    car = await find(car_id)
    if car["status"] != "ready":
        raise Refused("Wait for the model to finish before copying it.", 409)
    new_id = secrets.token_urlsafe(16)
    # The source photo stays with its owner; it can show a plate or a driveway.
    ignore = None if car["owner"] == g.owner else shutil.ignore_patterns("photo.jpg")
    await asyncio.to_thread(shutil.copytree, folder(car_id), folder(new_id), ignore=ignore)
    await current_app.db.insert(
        id=new_id,
        owner=g.owner,
        name=clean_name(f"{car['name']} copy", "Copy"),
        status="ready",
        sample=car["sample"],
        quality=car["quality"],
        meta=car["meta"],
        design=car["design"],
    )
    return jsonify(public(await find(new_id))), 201


@api.put("/<car_id>/design")
async def save_design(car_id: str):
    await owned(car_id)
    raw = await request.get_data()
    if len(raw) > MAX_DESIGN_BYTES:
        raise Refused("This design is too large to save.", 413)
    try:
        design = json.loads(raw)
    except ValueError:
        design = None
    if not isinstance(design, dict) or not isinstance(design.get("layers"), list):
        raise Refused("That isn't a design.")
    await current_app.db.update(car_id, design=design)
    return "", 204


@api.post("/<car_id>/assets")
async def add_asset(car_id: str):
    await owned(car_id)
    data = await asyncio.to_thread(images.artwork, await body_of("image"))
    assets = folder(car_id) / "assets"
    assets.mkdir(exist_ok=True)
    name = hashlib.sha256(data).hexdigest()[:24] + ".webp"
    if not (assets / name).exists() and len(list(assets.iterdir())) >= MAX_ASSETS:
        raise Refused(f"A car can hold {MAX_ASSETS} images. Copy it to start fresh.", 409)
    (assets / name).write_bytes(data)
    return jsonify(asset=name), 201


async def store(car_id: str, field: str, convert, filename: str):
    await owned(car_id)
    data = await asyncio.to_thread(convert, await body_of(field))
    (folder(car_id) / filename).write_bytes(data)
    await current_app.db.update(car_id)
    return "", 204


@api.put("/<car_id>/mask")
async def save_mask(car_id: str):
    return await store(car_id, "mask", images.zone_mask, "mask.png")


@api.put("/<car_id>/thumb")
async def save_thumb(car_id: str):
    return await store(car_id, "thumb", images.thumbnail, "thumb.jpg")


async def deliver(path: Path, mimetype: str, seconds: int):
    if not path.is_file():
        abort(404)
    return await send_file(path, mimetype=mimetype, cache_timeout=seconds, conditional=True)


@api.get("/<car_id>/model.glb")
async def model(car_id: str):
    car = await find(car_id)
    path = SAMPLE_MODEL if car["sample"] else folder(car_id) / "model.glb"
    return await deliver(path, "model/gltf-binary", 86400)


@api.get("/<car_id>/mask.png")
async def mask(car_id: str):
    await find(car_id)
    return await deliver(folder(car_id) / "mask.png", "image/png", 0)


@api.get("/<car_id>/thumb.jpg")
async def thumb(car_id: str):
    await find(car_id)
    return await deliver(folder(car_id) / "thumb.jpg", "image/jpeg", 0)


@api.get("/<car_id>/photo.jpg")
async def photo(car_id: str):
    await owned(car_id)
    return await deliver(folder(car_id) / "photo.jpg", "image/jpeg", 86400)


@api.get("/<car_id>/assets/<name>")
async def asset(car_id: str, name: str):
    await find(car_id)
    if not ASSET_NAME.fullmatch(name):
        abort(404)
    return await deliver(folder(car_id) / "assets" / name, "image/webp", 31536000)
