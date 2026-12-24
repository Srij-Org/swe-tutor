"""Personal Tutor: a local, evidence-based AI tutor for any subject (it began as SWE Tutor)."""

import os
import sys

# How long the app waits, once it's told to stop, for the requests still running: long enough for an answer that's
# being marked, while one stuck on a database that has stopped answering would never finish.
STOP_WAIT_S = 15


def _utf8_relaunch(args: list[str], platform: str = os.name, utf8_mode: int = sys.flags.utf8_mode) -> list[str] | None:
    """The command to restart in UTF-8 mode, or None when not needed.

    Windows Python reads and writes text in the locale's code page (often cp1252) unless UTF-8 mode
    is on, which garbles the curriculum, notes and runner output. Elsewhere UTF-8 is already the default.
    """
    if platform != "nt" or utf8_mode:
        return None
    return [sys.executable, "-X", "utf8", "-m", "swe_tutor", *args]


def main() -> None:
    """`uv run tutor`: start the local server and open the app in the browser."""
    import argparse
    import logging
    import subprocess
    import threading
    import webbrowser

    relaunch = _utf8_relaunch(sys.argv[1:])
    if relaunch:
        proc = subprocess.Popen(relaunch, env={**os.environ, "PYTHONUTF8": "1"})
        try:
            sys.exit(proc.wait())
        except KeyboardInterrupt:  # the console sends Ctrl+C to both: let the server shut down
            sys.exit(proc.wait())

    import uvicorn

    from swe_tutor.config import get_settings

    parser = argparse.ArgumentParser(prog="tutor", description="Run Personal Tutor locally.")
    parser.add_argument("--no-browser", action="store_true", help="don't open a browser tab")
    parser.add_argument("--reload", action="store_true", help="auto-reload on code changes (development)")
    args = parser.parse_args()

    settings = get_settings()
    url = f"http://{settings.host}:{settings.port}"
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if not args.no_browser:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    print(f"Personal Tutor running at {url} (Ctrl+C to stop)", flush=True)
    uvicorn.run(
        "swe_tutor.api.app:app", host=settings.host, port=settings.port, reload=args.reload, log_level="warning",
        timeout_graceful_shutdown=STOP_WAIT_S,
    )
    # Quit in the app and Ctrl+C come back here (`make stop` and the Dock end it sooner). Leave now: Python would first
    # wait for the thread of any request that's still stuck, however long that takes.
    os._exit(0)
