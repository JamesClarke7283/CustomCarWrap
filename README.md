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

## Use it on a phone

Set `HOST=0.0.0.0` in `.env`, restart, and open `http://<this computer's address>:5000` on a phone on
the same network. Anyone on that network can then use it, and your fal.ai credit, too. Each browser
has its own cars, so open a car made on the computer through its Share link and copy it.

One finger turns the car. On a selected image, one finger moves it and two resize and rotate it.
Copying links works over plain HTTP; the phone's share sheet and installing it as an app need HTTPS.

## Link previews

Paste a Share link into Signal, WhatsApp, Telegram or similar and it shows a picture of the wrapped car.
The site has to be on the internet over HTTPS for that. Pressing Share refreshes the picture. Messengers
keep their own copy, so a link that was already sent keeps the old one.

## Put it on a server

`deploy/` holds a Dockerfile and compose file. The Dockerfile takes the latest `main` from GitHub, so to
update, push and then build again.

```sh
cd deploy
cp ../.env.example .env     # then set FAL_KEY; SECURE_COOKIES=1 when it's served over HTTPS
docker compose up -d --build
```

`compose.override.yaml` opens it on http://127.0.0.1:5000. Cars and models live in the `data` volume.
Everyone who can reach it can spend your fal.ai credit, up to `MAX_GENERATIONS_PER_DAY`.

## What it costs

Each uploaded photo is one paid run of [TRELLIS.2 on fal.ai](https://fal.ai/models/fal-ai/trellis-2):
about $0.25 for Draft, $0.30 for Standard and $0.35 for High. Wrapping, editing and exporting are free.

Each finished model is kept in `instance/models/`, named after a SHA-256 hash of the photo and the
detail setting. Upload the same photo at the same setting again and that model is reused: no charge,
and it doesn't count towards the daily limit. Another setting is a new model. Deleting a car keeps its
model unless you tick "Delete the 3D model too", which is also how to get a fresh build. The oldest go
first past `MODEL_CACHE_MB` (default 2000).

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
