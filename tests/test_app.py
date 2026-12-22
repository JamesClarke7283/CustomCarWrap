"""End-to-end through the HTTP API, with a stand-in for the paid image-to-3D service."""

import asyncio
import html
import io
import os
import re

import numpy as np
import pytest
import trimesh
from PIL import Image
from quart.datastructures import FileStorage

from customcarwrap import create_app
from customcarwrap.cache import ModelCache
from customcarwrap.generation import GenerationError

HEADERS = {"X-CCW": "1"}


def picture(size=(640, 480), fmt="JPEG", mode="RGB", colour="navy") -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, colour).save(out, fmt)
    return out.getvalue()


def car_glb() -> bytes:
    """A blocky blue car facing +Z: long bonnet, cabin towards the back, textured like a real one."""
    body = trimesh.creation.box((1.8, 0.6, 4.4))
    body.apply_translation((0, 0.6, 0))
    cabin = trimesh.creation.box((1.5, 0.5, 2.0))
    cabin.apply_translation((0, 1.1, -0.6))
    mesh = trimesh.util.concatenate([body, cabin]).subdivide().subdivide()
    skin = Image.new("RGB", (8, 8), "navy")
    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=skin, metallicRoughnessTexture=skin
    )
    uv = np.random.default_rng(1).random((len(mesh.vertices), 2))
    mesh.visual = trimesh.visual.TextureVisuals(uv=uv, material=material)
    return mesh.export(file_type="glb")


class FakeGenerator:
    """Behaves like FalTrellis, without the network or the bill."""

    def __init__(self):
        self.submitted = 0
        self.error = None
        self.release = asyncio.Event()
        self.release.set()

    async def submit(self, photo, quality):
        assert photo.read_bytes()[:2] == b"\xff\xd8"
        self.submitted += 1
        if self.error:
            raise GenerationError(self.error)
        return {"status_url": "s", "response_url": "r"}

    async def wait(self, remote, on_status=lambda _: None):
        on_status({"status": "IN_PROGRESS"})
        await self.release.wait()
        return "https://files.example/model.glb"

    async def download(self, url, target, on_fraction=lambda _: None):
        target.write_bytes(car_glb())
        on_fraction(1.0)

    async def close(self):
        pass


@pytest.fixture
async def generator():
    return FakeGenerator()


@pytest.fixture
async def app(tmp_path, generator):
    app = create_app(
        {"DATA_DIR": str(tmp_path), "GENERATOR": generator, "MAX_GENERATIONS_PER_DAY": 2}
    )
    async with app.test_app():
        yield app


async def upload(client, data=None, headers=HEADERS, quality="standard"):
    photo = FileStorage(io.BytesIO(data or picture()), filename="car.jpg")
    return await client.post(
        "/api/cars", files={"photo": photo}, form={"quality": quality}, headers=headers
    )


async def settled(client, car_id):
    for _ in range(200):
        car = await (await client.get(f"/api/cars/{car_id}")).get_json()
        if car["status"] in ("ready", "failed"):
            return car
        await asyncio.sleep(0.02)
    raise AssertionError("car never finished")


def card(page: str) -> dict:
    found = re.findall(r'<meta property="og:([a-z:]+)" content="([^"]*)">', page)
    return {name: html.unescape(value) for name, value in found}


async def sample(client):
    return (await (await client.post("/api/cars/sample", headers=HEADERS)).get_json())["id"]


async def test_photo_becomes_a_wrappable_car(app):
    client = app.test_client()
    response = await upload(client)
    assert response.status_code == 201
    car = await settled(client, (await response.get_json())["id"])
    assert car["status"] == "ready", car["error"]
    matrix = np.array(car["meta"]["matrix"]).reshape(4, 4).T
    nose = matrix @ [0, 0.6, 2.2, 1]
    assert nose[0] == pytest.approx(0.5, abs=0.02), "the bonnet should point along +X"
    assert car["meta"]["size"][0] == pytest.approx(1)
    model = await client.get(f"/api/cars/{car['id']}/model.glb")
    assert (await model.get_data())[:4] == b"glTF"


async def test_progress_is_reported_while_building(app, generator):
    generator.release.clear()
    client = app.test_client()
    car_id = (await (await upload(client)).get_json())["id"]
    await asyncio.sleep(0.1)
    progress = (await (await client.get(f"/api/cars/{car_id}")).get_json())["progress"]
    assert progress["estimated"] and progress["label"] and 0 < progress["percent"] < 86
    generator.release.set()
    assert (await settled(client, car_id))["progress"] is None


async def test_unusable_model_fails_politely(app, generator, monkeypatch):
    monkeypatch.setitem(globals(), "car_glb", lambda: b"not a model")
    client = app.test_client()
    car = await settled(client, (await (await upload(client)).get_json())["id"])
    assert car["status"] == "failed" and "damaged" in car["error"]


async def test_failure_is_explained_and_can_be_retried(app, generator):
    generator.error = "The fal.ai account is out of credit."
    client = app.test_client()
    car_id = (await (await upload(client)).get_json())["id"]
    car = await settled(client, car_id)
    assert (car["status"], car["error"]) == ("failed", generator.error)
    generator.error = None
    await asyncio.sleep(0.05)
    assert (await client.post(f"/api/cars/{car_id}/retry", headers=HEADERS)).status_code == 200
    assert (await settled(client, car_id))["status"] == "ready"


async def test_daily_cap_stops_paid_runs(app, generator):
    client = app.test_client()
    photos = [picture(colour=c) for c in ("red", "green", "blue")]
    codes = [(await upload(client, photo)).status_code for photo in photos]
    assert codes == [201, 201, 429]
    await asyncio.sleep(0.05)
    assert generator.submitted == 2


async def build(client, *args, **kwargs):
    return await settled(client, (await (await upload(client, *args, **kwargs)).get_json())["id"])


async def test_same_photo_and_quality_is_only_paid_for_once(app, generator):
    client, stranger = app.test_client(), app.test_client()
    first = await build(client)
    again = await build(client)
    theirs = await build(stranger)
    assert generator.submitted == 1
    assert first["status"] == again["status"] == theirs["status"] == "ready"
    assert len({first["id"], again["id"], theirs["id"]}) == 3
    assert again["meta"] == first["meta"]
    # The same picture saved as another file type decodes to the same pixels.
    assert (await build(client, picture(fmt="PNG")))["status"] == "ready"
    assert generator.submitted == 1
    # Another quality is another model, and another photo is another car.
    assert (await build(client, quality="draft"))["quality"] == "draft"
    assert generator.submitted == 2
    # The daily limit of 2 is used up, but reuse is still allowed.
    assert (await upload(client, picture(colour="red"))).status_code == 429
    assert (await build(client, quality="draft"))["status"] == "ready"
    assert generator.submitted == 2


async def test_same_photo_twice_at_once_shares_one_build(app, generator):
    generator.release.clear()
    client = app.test_client()
    sent = await asyncio.gather(*(upload(client) for _ in range(2)))
    ids = [(await response.get_json())["id"] for response in sent]
    await asyncio.sleep(0.1)
    generator.release.set()
    assert [(await settled(client, i))["status"] for i in ids] == ["ready", "ready"]
    assert generator.submitted == 1


async def test_shared_build_that_fails_can_be_retried(app, generator):
    generator.release.clear()
    client = app.test_client()
    ids = [(await (await upload(client)).get_json())["id"] for _ in range(2)]
    await asyncio.sleep(0.1)
    assert (await client.delete(f"/api/cars/{ids[0]}", headers=HEADERS)).status_code == 204
    assert (await settled(client, ids[1]))["status"] == "failed"
    generator.release.set()
    await asyncio.sleep(0.05)
    assert (await client.post(f"/api/cars/{ids[1]}/retry", headers=HEADERS)).status_code == 200
    assert (await settled(client, ids[1]))["status"] == "ready"
    assert generator.submitted == 2


async def test_deleting_a_car_keeps_its_model_unless_asked(app, generator):
    client = app.test_client()
    car = await build(client)
    await client.delete(f"/api/cars/{car['id']}", headers=HEADERS)
    car = await build(client)
    assert generator.submitted == 1
    other = await build(client)
    await client.delete(f"/api/cars/{car['id']}?model=1", headers=HEADERS)
    assert not list(app.jobs.cache.folder.iterdir())
    assert (await client.get(f"/api/cars/{other['id']}/model.glb")).status_code == 200
    await build(client)
    assert generator.submitted == 2


async def test_cache_can_be_turned_off(tmp_path, generator):
    config = {"DATA_DIR": str(tmp_path), "GENERATOR": generator, "MODEL_CACHE_MB": 0}
    async with create_app(config).test_app() as running:
        client = running.test_client()
        assert [(await build(client))["status"] for _ in range(2)] == ["ready", "ready"]
    assert generator.submitted == 2


async def test_damaged_models_are_not_reused(app, generator, monkeypatch):
    client = app.test_client()
    with monkeypatch.context() as patch:
        patch.setitem(globals(), "car_glb", lambda: b"not a model")
        assert (await build(client))["status"] == "failed"
    assert (await build(client))["status"] == "ready"
    assert generator.submitted == 2


async def test_cars_from_before_the_cache_are_reused(tmp_path, generator):
    config = {"DATA_DIR": str(tmp_path), "GENERATOR": generator}
    async with create_app(config).test_app() as running:
        await build(running.test_client())
    for file in (tmp_path / "models").iterdir():
        file.unlink()
    async with create_app(config).test_app() as running:
        assert (await build(running.test_client()))["status"] == "ready"
    assert generator.submitted == 1


async def test_cache_stays_under_its_limit(tmp_path):
    cache = ModelCache(tmp_path / "models", 250)
    model = tmp_path / "model.glb"
    for i in range(4):
        model.unlink(missing_ok=True)
        model.write_bytes(bytes([i]) * 100)
        os.utime(model, (i, i))
        cache.keep(str(i), model)
    assert [cache.has(str(i)) for i in range(4)] == [False, False, True, True]


@pytest.mark.parametrize("data", [b"not an image", picture((100, 100))])
async def test_bad_photos_cost_nothing(app, generator, data):
    response = await upload(app.test_client(), data)
    assert response.status_code == 400
    assert (await response.get_json())["error"]
    assert generator.submitted == 0


async def test_no_key_means_no_uploads(tmp_path):
    app = create_app({"DATA_DIR": str(tmp_path), "FAL_KEY": ""})
    assert (await upload(app.test_client())).status_code == 503


async def test_changes_need_the_header(app, generator):
    assert (await upload(app.test_client(), headers={})).status_code == 403
    assert generator.submitted == 0


async def test_strangers_can_look_but_not_touch(app):
    owner, stranger = app.test_client(), app.test_client()
    car_id = (await (await upload(owner)).get_json())["id"]
    await settled(owner, car_id)
    url = f"/api/cars/{car_id}"
    assert (await stranger.get(url)).status_code == 200
    assert (await stranger.get(f"{url}/photo.jpg")).status_code == 403
    assert (await stranger.put(f"{url}/design", json={"layers": []}, headers=HEADERS)).status_code == 403
    assert (await stranger.delete(url, headers=HEADERS)).status_code == 403
    copied = await stranger.post(f"{url}/copy", headers=HEADERS)
    assert copied.status_code == 201
    new_id = (await copied.get_json())["id"]
    assert not (app.cars_dir / new_id / "photo.jpg").exists()


async def test_design_images_and_delete(app):
    client = app.test_client()
    url = f"/api/cars/{await sample(client)}"
    design = {"layers": [{"kind": "image", "scale": 2}], "film": {"color": "#112233"}}
    assert (await client.put(f"{url}/design", json=design, headers=HEADERS)).status_code == 204
    assert (await (await client.get(url)).get_json())["design"] == design
    assert (await client.put(f"{url}/design", json=[1], headers=HEADERS)).status_code == 400

    art = FileStorage(io.BytesIO(picture(fmt="PNG", mode="RGBA")), filename="a.png")
    saved = await client.post(f"{url}/assets", files={"image": art}, headers=HEADERS)
    name = (await saved.get_json())["asset"]
    assert (await client.get(f"{url}/assets/{name}")).mimetype == "image/webp"
    assert (await client.get(f"{url}/assets/..%2f..%2fcustomcarwrap.db")).status_code == 404

    folder = app.cars_dir / url.rsplit("/", 1)[1]
    assert folder.exists()
    assert (await client.delete(url, headers=HEADERS)).status_code == 204
    assert not folder.exists()
    assert (await client.get(url)).status_code == 404


async def test_restart_never_pays_twice(tmp_path, generator):
    config = {"DATA_DIR": str(tmp_path), "GENERATOR": generator}
    app = create_app(config)
    for car_id, remote in (("known", {"status_url": "s", "response_url": "r"}), ("lost", None)):
        (app.cars_dir / car_id).mkdir()
        await app.db.insert(
            id=car_id, owner="o" * 40, name="x", status="generating", remote=remote
        )
    async with app.test_app():
        client = app.test_client()
        assert (await settled(client, "known"))["status"] == "ready"
        assert (await settled(client, "lost"))["status"] == "failed"
    assert generator.submitted == 0


async def test_shared_link_previews_the_wrapped_car(app):
    owner, messenger = app.test_client(), app.test_client()
    car_id = await sample(owner)
    page = await (await messenger.get(f"/view/{car_id}")).get_data(as_text=True)
    assert "/static/img/preview.jpg" in card(page)["image"], "no picture yet, so the general one"

    shot = FileStorage(io.BytesIO(picture((1200, 800))), filename="thumb.jpg")
    await owner.put(f"/api/cars/{car_id}/thumb", files={"thumb": shot}, headers=HEADERS)
    await owner.patch(f"/api/cars/{car_id}", json={"name": 'Dad\'s "Red" <GT>'}, headers=HEADERS)
    app.config["PUBLIC_URL"] = "https://wraps.example/"
    # The owner may paste the address bar instead of the Share link. That redirects to the same card.
    moved = await messenger.get(f"/studio/{car_id}")
    page = await (await messenger.get(moved.headers["Location"])).get_data(as_text=True)
    seen = card(page)
    assert seen["title"] == 'Dad\'s "Red" <GT>'
    assert seen["url"] == f"https://wraps.example/view/{car_id}"
    assert seen["image"].startswith(f"https://wraps.example/api/cars/{car_id}/thumb.jpg?v=")
    image = await messenger.get(seen["image"].removeprefix("https://wraps.example"))
    assert (image.status_code, image.mimetype) == (200, "image/jpeg")
    assert Image.open(io.BytesIO(await image.get_data())).size == (1200, 800)


async def test_previews_use_the_address_they_were_asked_for(tmp_path):
    app = create_app({"DATA_DIR": str(tmp_path), "FAL_KEY": "", "SECURE_COOKIES": True})
    page = await (await app.test_client().get("/", headers={"Host": "cars.example"})).get_data(as_text=True)
    assert card(page)["image"] == "https://cars.example/static/img/preview.jpg"


async def test_pages(app):
    client = app.test_client()
    home = await client.get("/")
    assert home.status_code == 200
    assert "nonce-" in home.headers["Content-Security-Policy"]
    car_id = await sample(client)
    assert (await client.get(f"/studio/{car_id}")).status_code == 200
    assert (await app.test_client().get(f"/view/{car_id}")).status_code == 200
    assert (await client.get("/studio/nope")).status_code == 404
