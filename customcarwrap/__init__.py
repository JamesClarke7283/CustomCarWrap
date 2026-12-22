"""CustomCarWrap: photo of a car in, wrappable 3D model out."""

from __future__ import annotations

import mimetypes
import os
import secrets
from pathlib import Path

from dotenv import load_dotenv
from quart import Quart, g, jsonify, render_template, request

from .cache import ModelCache
from .db import Database
from .generation import FalTrellis
from .jobs import JobRunner

ROOT = Path(__file__).resolve().parent.parent
OWNER_COOKIE = "ccw_owner"
mimetypes.add_type("application/manifest+json", ".webmanifest")


def create_app(config: dict | None = None) -> Quart:
    load_dotenv(ROOT / ".env")
    app = Quart(__name__)
    app.config.update(
        DATA_DIR=os.environ.get("DATA_DIR", str(ROOT / "instance")),
        FAL_KEY=os.environ.get("FAL_KEY", ""),
        MAX_GENERATIONS_PER_DAY=int(os.environ.get("MAX_GENERATIONS_PER_DAY", "25")),
        MODEL_CACHE_MB=int(os.environ.get("MODEL_CACHE_MB", "2000")),
        PUBLIC_URL=os.environ.get("PUBLIC_URL", ""),
        SECURE_COOKIES=os.environ.get("SECURE_COOKIES", "0") == "1",
        MAX_CONTENT_LENGTH=25 * 1024 * 1024,
        SEND_FILE_MAX_AGE_DEFAULT=0,  # revalidate, so an update reaches open browsers
    )
    app.config.update(config or {})

    data_dir = Path(app.config["DATA_DIR"])
    (data_dir / "cars").mkdir(parents=True, exist_ok=True)
    app.db = Database(data_dir / "customcarwrap.db")
    app.cars_dir = data_dir / "cars"
    generator = app.config.get("GENERATOR")
    if generator is None and app.config["FAL_KEY"]:
        generator = FalTrellis(app.config["FAL_KEY"])
    cache = ModelCache(data_dir / "models", app.config["MODEL_CACHE_MB"] * 1_000_000)
    app.jobs = JobRunner(app.db, app.cars_dir, generator, cache)

    from .api import api
    from .pages import pages

    app.register_blueprint(api)
    app.register_blueprint(pages)

    @app.context_processor
    def links() -> dict:
        def absolute(path: str) -> str:
            """Messengers only accept full addresses in link previews, and Signal only HTTPS ones."""
            base = app.config["PUBLIC_URL"]
            if not base:
                scheme = "https" if app.config["SECURE_COOKIES"] else request.scheme
                base = f"{scheme}://{request.host}"
            return base.rstrip("/") + path

        return {"absolute": absolute}

    @app.before_serving
    async def startup() -> None:
        await app.jobs.keep_existing()
        await app.jobs.resume()

    @app.after_serving
    async def shutdown() -> None:
        await app.jobs.close()

    @app.before_request
    async def identify() -> None:
        g.nonce = secrets.token_urlsafe(16)
        g.owner = request.cookies.get(OWNER_COOKIE, "")
        g.new_owner = len(g.owner) < 32
        if g.new_owner:
            g.owner = secrets.token_urlsafe(32)

    @app.after_request
    async def finish(response):
        if g.get("new_owner") and not request.path.startswith("/static/"):
            response.set_cookie(
                OWNER_COOKIE,
                g.owner,
                max_age=60 * 60 * 24 * 365 * 2,
                httponly=True,
                samesite="Lax",
                secure=app.config["SECURE_COOKIES"],
            )
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        if response.mimetype == "text/html":
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; "
                f"script-src 'self' 'nonce-{g.get('nonce', '')}'; "
                "style-src 'self' 'unsafe-inline'; "
                "img-src 'self' blob: data:; connect-src 'self' blob: data:; "
                "media-src 'self' blob:; object-src 'none'; base-uri 'none'; "
                "form-action 'self'; frame-ancestors 'self'"
            )
        return response

    def wants_json() -> bool:
        return request.path.startswith("/api/")

    @app.errorhandler(404)
    async def not_found(_):
        if wants_json():
            return jsonify(error="That car doesn't exist or was deleted."), 404
        return await render_template("missing.html"), 404

    @app.errorhandler(413)
    async def too_large(_):
        return jsonify(error="That file is over 25 MB. Export a smaller copy and try again."), 413

    @app.errorhandler(500)
    async def broken(_):
        if wants_json():
            return jsonify(error="The server hit a problem. Check its log for details."), 500
        return "The server hit a problem. Check its log for details.", 500

    return app
