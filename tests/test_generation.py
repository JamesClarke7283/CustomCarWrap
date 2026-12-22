"""The fal.ai client against a scripted transport. Nothing here touches the network."""

import httpx
import pytest

from customcarwrap.generation import FalTrellis, GenerationError

QUEUE = "https://queue.fal.run/fal-ai/trellis-2/requests/1"
REMOTE = {"status_url": f"{QUEUE}/status", "response_url": QUEUE}


def client(handler):
    return FalTrellis("secret", poll_seconds=0, transport=httpx.MockTransport(handler))


@pytest.fixture
def photo(tmp_path):
    path = tmp_path / "photo.jpg"
    path.write_bytes(b"jpeg")
    return path


async def test_full_run_keeps_the_key_on_the_queue_host(photo, tmp_path):
    seen, statuses = [], iter(["IN_QUEUE", "IN_PROGRESS", "COMPLETED"])

    def handler(request):
        seen.append((request.url.host, request.headers.get("authorization")))
        if request.method == "POST":
            return httpx.Response(200, json=REMOTE)
        if request.url.path.endswith("/status"):
            return httpx.Response(200, json={"status": next(statuses)})
        if request.url.host == "queue.fal.run":
            return httpx.Response(200, json={"model_glb": {"url": "https://files.example/m.glb"}})
        return httpx.Response(200, content=b"glTF")

    fal, reported = client(handler), []
    remote = await fal.submit(photo, "standard")
    url = await fal.wait(remote, lambda body: reported.append(body["status"]))
    await fal.download(url, tmp_path / "model.glb")
    assert reported == ["IN_QUEUE", "IN_PROGRESS", "COMPLETED"]
    assert (tmp_path / "model.glb").read_bytes() == b"glTF"
    assert all((auth == "Key secret") == (host == "queue.fal.run") for host, auth in seen)


@pytest.mark.parametrize(
    ("code", "body", "expected"),
    [
        (401, "", "API key"),
        (403, "Exhausted balance", "credit"),
        (422, "", "photo"),
        (429, "", "busy"),
        (500, "", "500"),
    ],
)
async def test_errors_say_what_to_do_and_are_not_resubmitted(photo, code, body, expected):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(code, text=body)

    with pytest.raises(GenerationError, match=expected):
        await client(handler).submit(photo, "draft")
    assert len(calls) == 1


async def test_polling_survives_a_blip():
    replies = iter([httpx.Response(502), httpx.Response(200, json={"status": "COMPLETED"}),
                    httpx.Response(200, json={"model_glb": {"url": "https://f.example/m"}})])  # fmt: skip
    assert await client(lambda _: next(replies)).wait(REMOTE) == "https://f.example/m"


async def test_key_is_not_sent_to_another_host():
    calls = []
    fal = client(lambda request: calls.append(request))
    with pytest.raises(GenerationError):
        await fal.wait({"status_url": "https://evil.example/s", "response_url": QUEUE})
    assert not calls


async def test_broken_download_leaves_nothing_behind(tmp_path):
    with pytest.raises(GenerationError):
        await client(lambda _: httpx.Response(404)).download("https://f.example/m", tmp_path / "m.glb")
    assert not list(tmp_path.iterdir())
