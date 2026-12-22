"""Every uploaded image is decoded and re-encoded: this drops metadata and rejects non-images."""

from __future__ import annotations

import io

from PIL import Image, ImageOps, UnidentifiedImageError

Image.MAX_IMAGE_PIXELS = 80_000_000
FORMATS = ("JPEG", "PNG", "WEBP", "GIF", "BMP", "TIFF", "AVIF")


class ImageError(ValueError):
    pass


def _open(data: bytes) -> Image.Image:
    try:
        image = Image.open(io.BytesIO(data), formats=FORMATS)
        image.load()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ImageError("That file isn't an image we can read. Use a JPG, PNG or WebP.") from exc
    return ImageOps.exif_transpose(image)


def car_photo(data: bytes) -> bytes:
    image = _open(data)
    if min(image.size) < 256:
        raise ImageError("That photo is too small. Use one at least 256 pixels on each side.")
    if image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info:
        rgba = image.convert("RGBA")
        image = Image.new("RGB", rgba.size, "white")
        image.paste(rgba, mask=rgba.getchannel("A"))
    image = image.convert("RGB")
    image.thumbnail((1536, 1536), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    image.save(out, "JPEG", quality=92)
    return out.getvalue()


def artwork(data: bytes) -> bytes:
    image = _open(data).convert("RGBA")
    image.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    image.save(out, "WEBP", quality=92, method=4)
    return out.getvalue()


def zone_mask(data: bytes) -> bytes:
    image = _open(data).convert("RGB")
    if image.size not in ((1024, 1024), (2048, 2048)):
        raise ImageError("Unexpected mask size.")
    out = io.BytesIO()
    image.save(out, "PNG", compress_level=6)
    return out.getvalue()


def thumbnail(data: bytes) -> bytes:
    image = _open(data).convert("RGB")
    image.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    image.save(out, "JPEG", quality=85)
    return out.getvalue()
