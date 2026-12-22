"""End-to-end through the HTTP API, with a stand-in for the paid image-to-3D service."""

import asyncio
import io

import numpy as np
import pytest
import trimesh
from PIL import Image
from quart.datastructures import FileStorage

from customcarwrap import create_app
from customcarwrap.generation import GenerationError

HEADERS = {"X-CCW": "1"}


def picture(size=(640, 480), fmt="JPEG", mode="RGB") -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, "navy").save(out, fmt)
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


async def upload(client, data=None, headers=HEADERS):
    photo = FileStorage(io.BytesIO(data or picture()), filename="car.jpg")
    return await client.post("/api/cars", files={"photo": photo}, headers=headers)


async def settled(client, car_id):
    for _ in range(200):
        car = await (await client.get(f"/api/cars/{car_id}")).get_json()
        if car["status"] in ("ready", "failed"):
            return car
        await asyncio.sleep(0.02)
    raise AssertionError("car never finished")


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
    codes = [(await upload(client)).status_code for _ in range(3)]
    assert codes == [201, 201, 429]
    await asyncio.sleep(0.05)
    assert generator.submitted == 2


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


async def test_pages(app):
    client = app.test_client()
    home = await client.get("/")
    assert home.status_code == 200
    assert "nonce-" in home.headers["Content-Security-Policy"]
    car_id = await sample(client)
    assert (await client.get(f"/studio/{car_id}")).status_code == 200
    assert (await app.test_client().get(f"/view/{car_id}")).status_code == 200
    assert (await client.get("/studio/nope")).status_code == 404
