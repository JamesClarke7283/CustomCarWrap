"""Image-to-3D with TRELLIS.2 (Microsoft, MIT licence), hosted on fal.ai's queue API."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

import httpx

QUALITY = {
    # resolution of the 3D grid, texture size, triangle budget
    "draft": {"resolution": 512, "texture_size": 1024, "decimation_target": 100_000},
    "standard": {"resolution": 1024, "texture_size": 2048, "decimation_target": 200_000},
    "high": {"resolution": 1536, "texture_size": 4096, "decimation_target": 300_000},
}
MAX_MODEL_BYTES = 120 * 1024 * 1024


class GenerationError(Exception):
    """Message is safe to show to the person who uploaded the photo."""


class FalTrellis:
    endpoint = "https://queue.fal.run/fal-ai/trellis-2"

    def __init__(
        self,
        key: str,
        *,
        poll_seconds: float = 2.0,
        timeout_seconds: float = 600,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.poll_seconds = poll_seconds
        self.timeout_seconds = timeout_seconds
        self.http = httpx.AsyncClient(timeout=60, transport=transport)
        # Sent per request, only to the queue host, never to the file host.
        self.auth = {"Authorization": f"Key {key}"}

    async def close(self) -> None:
        await self.http.aclose()

    async def submit(self, photo: Path, quality: str) -> dict:
        encoded = base64.b64encode(await asyncio.to_thread(photo.read_bytes)).decode()
        payload = {"image_url": f"data:image/jpeg;base64,{encoded}", **QUALITY[quality]}
        # Not retried: a repeat after an ambiguous failure could be billed twice.
        try:
            response = await self.http.post(self.endpoint, json=payload, headers=self.auth)
        except httpx.HTTPError as exc:
            raise GenerationError("Couldn't reach fal.ai. Check the connection and retry.") from exc
        self._check(response)
        body = response.json()
        return {"status_url": body["status_url"], "response_url": body["response_url"]}

    async def wait(self, remote: dict, on_status: Callable[[dict], None] = lambda _: None) -> str:
        """Poll until the model is finished and return its download URL."""
        for url in remote.values():
            if urlsplit(url).hostname != "queue.fal.run":
                raise GenerationError("fal.ai returned an unexpected address.")
        deadline = asyncio.get_running_loop().time() + self.timeout_seconds
        while True:
            body = await self._get(remote["status_url"])
            on_status(body)
            if body.get("status") == "COMPLETED":
                break
            if asyncio.get_running_loop().time() > deadline:
                raise GenerationError("The 3D model took too long. Try again in a few minutes.")
            await asyncio.sleep(self.poll_seconds)
        result = await self._get(remote["response_url"])
        try:
            return result["model_glb"]["url"]
        except (KeyError, TypeError) as exc:
            raise GenerationError("fal.ai finished without returning a model. Try again.") from exc

    async def _get(self, url: str) -> dict:
        for attempt in range(5):
            try:
                response = await self.http.get(url, headers=self.auth)
            except httpx.HTTPError:
                response = None
            if response is not None and response.status_code < 500:
                self._check(response)
                return response.json()
            await asyncio.sleep(self.poll_seconds * (attempt + 1))
        raise GenerationError("Lost contact with fal.ai while it was building the model.")

    async def download(
        self, url: str, target: Path, on_fraction: Callable[[float], None] = lambda _: None
    ) -> None:
        if urlsplit(url).scheme != "https":
            raise GenerationError("fal.ai returned an unexpected address.")
        partial = target.with_suffix(".part")
        size = 0
        try:
            async with self.http.stream("GET", url, follow_redirects=True) as response:
                response.raise_for_status()
                expected = int(response.headers.get("content-length", 0))
                with partial.open("wb") as out:
                    async for chunk in response.aiter_bytes(1 << 18):
                        size += len(chunk)
                        if size > MAX_MODEL_BYTES:
                            raise GenerationError("The generated model is too large to open.")
                        out.write(chunk)
                        if expected:
                            on_fraction(min(1.0, size / expected))
        except httpx.HTTPError as exc:
            partial.unlink(missing_ok=True)
            raise GenerationError("The model was built but the download failed. Try again.") from exc
        except GenerationError:
            partial.unlink(missing_ok=True)
            raise
        partial.replace(target)

    @staticmethod
    def _check(response: httpx.Response) -> None:
        code = response.status_code
        if code < 400:
            return
        text = response.text[:500].lower()
        if "balance" in text or code == 402:
            raise GenerationError("The fal.ai account is out of credit. Top it up, then retry.")
        if code in (401, 403):
            raise GenerationError("fal.ai rejected the API key. Check FAL_KEY in .env.")
        if code == 422:
            raise GenerationError(
                "The model couldn't use this photo. Try one with the whole car in frame."
            )
        if code == 429:
            raise GenerationError("fal.ai is busy right now. Try again in a minute.")
        raise GenerationError(f"fal.ai returned an error ({code}). Try again.")
