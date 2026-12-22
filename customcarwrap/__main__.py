import asyncio
import os

from hypercorn.asyncio import serve
from hypercorn.config import Config

from . import create_app


def main() -> None:
    app = create_app()  # reads .env, so HOST and PORT can live there too
    config = Config()
    config.bind = [f"{os.environ.get('HOST', '127.0.0.1')}:{os.environ.get('PORT', '5000')}"]
    config.accesslog = None
    config.errorlog = "-"
    if not app.jobs.available:
        print("FAL_KEY is not set: only the sample car will work.")
    print(f"CustomCarWrap is running at http://{config.bind[0]}")
    asyncio.run(serve(app, config))


if __name__ == "__main__":
    main()
