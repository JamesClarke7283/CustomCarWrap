from __future__ import annotations

import secrets

from quart import Blueprint, abort, current_app, g, redirect, render_template, url_for

pages = Blueprint("pages", __name__)


async def load(car_id: str) -> dict:
    car = await current_app.db.get(car_id) or abort(404)
    car["thumb"] = (current_app.cars_dir / car["id"] / "thumb.jpg").exists()
    return car


def card_image(car: dict) -> str | None:
    """The wrapped car, for link previews. The version makes messengers fetch it again after a change."""
    if not car["thumb"]:
        return None
    return url_for("api.thumb", car_id=car["id"], v=int(car["updated"] * 1000))


@pages.get("/")
async def home():
    cars = await current_app.db.owned_by(g.owner)
    for car in cars:
        car["thumb"] = (current_app.cars_dir / car["id"] / "thumb.jpg").exists()
    return await render_template("home.html", cars=cars, can_generate=current_app.jobs.available)


@pages.get("/studio/<car_id>")
async def studio(car_id: str):
    car = await load(car_id)
    if not secrets.compare_digest(car["owner"], g.owner):
        return redirect(url_for("pages.view", car_id=car_id))
    return await render_template("studio.html", car=car, mine=True, card_image=card_image(car))


@pages.get("/view/<car_id>")
async def view(car_id: str):
    car = await load(car_id)
    return await render_template("studio.html", car=car, mine=False, card_image=card_image(car))
