# Custom Car Wrap

Upload one photo of a car. An AI model turns it into a 3D car, and you wrap that car in coloured
film, images, patterns and lettering, then turn it around and export it.

Python (Quart) on the server, Tailwind CSS and three.js in the browser. No bundler.

## Run it

```sh
uv sync                     # or: python -m venv .venv && .venv/bin/pip install quart hypercorn httpx pillow numpy trimesh python-dotenv
cp .env.example .env        # then put your fal.ai key in FAL_KEY
.venv/bin/python -m customcarwrap
```

Open http://127.0.0.1:5000. Without a key, only the sample car works.

## What it costs

Each uploaded photo is one paid run of [TRELLIS.2 on fal.ai](https://fal.ai/models/fal-ai/trellis-2):
about $0.25 for Draft, $0.30 for Standard and $0.35 for High. Wrapping, editing and exporting are free.

`MAX_GENERATIONS_PER_DAY` in `.env` (default 25) caps paid runs across all visitors. The key stays on
the server.

## How it works

1. `images.py` checks and re-encodes the photo. `generation.py` sends it to fal.ai.
2. `jobs.py` runs the build in the background, reports progress, and picks up again after a restart.
   fal.ai doesn't say how far along the AI is, so that part of the percentage is an estimate from
   typical times. Queueing and downloading are real.
3. `analysis.py` straightens the model, works out which end is the front, and finds the wheels and
   paint colour.
4. In the browser, `engine/zones.js` sorts the surface into body, windows, wheels and bare parts.
   `engine/shader.js` projects artwork onto the body live, so moving an image never re-renders textures.

The AI sees one photo, so it invents the sides the camera didn't. The Trim tab fixes areas it got wrong.
The vinyl estimate is a guide only.

Cars are stored in `instance/`. Whoever uploads a car owns it through a browser cookie: anyone with the
link can look or make a copy, but only the owner can change it or see the original photo.

## Working on it

```sh
.venv/bin/python -m pytest          # no network, no cost
scripts/build_css.sh --watch        # after changing classes; needs the Tailwind v4 CLI
```

Restart the server after changing Python or templates. If you put this on the internet, serve it over
HTTPS and set `SECURE_COOKIES=1`.

## Licence

Copyright (C) 2026 James David Clarke

This program is free software: you can redistribute it and/or modify it under the terms of the GNU
Affero General Public License as published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version. It comes with no warranty. See [LICENSE](LICENSE).

If you run a changed version as a website, you must offer its visitors your source code. The link in
the home page footer is there for that, so point it at your own copy.

The parts listed below belong to their authors and keep their own licences.

## Credits

- Image to 3D: [TRELLIS.2](https://github.com/microsoft/TRELLIS.2), Microsoft, MIT.
- Sample car: [Car Concept](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept)
  by Eric Chadwick, © 2024 Darmstadt Graphics Group GmbH, CC BY 4.0. Parts merged and a second UV map
  added by `scripts/prepare_sample_car.py`.
- [three.js](https://threejs.org), MIT. Anybody and Instrument Sans, SIL Open Font License.
