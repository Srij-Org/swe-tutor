"""SWE Tutor: a local, evidence-based AI tutor for software engineering."""


def main() -> None:
    """`uv run tutor`: start the local server and open the app in the browser."""
    import argparse
    import logging
    import threading
    import webbrowser

    import uvicorn

    from swe_tutor.config import get_settings

    parser = argparse.ArgumentParser(prog="tutor", description="Run the SWE Tutor locally.")
    parser.add_argument("--no-browser", action="store_true", help="don't open a browser tab")
    parser.add_argument("--reload", action="store_true", help="auto-reload on code changes (development)")
    args = parser.parse_args()

    settings = get_settings()
    url = f"http://{settings.host}:{settings.port}"
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    if not args.no_browser:
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    print(f"SWE Tutor running at {url} (Ctrl+C to stop)")
    uvicorn.run("swe_tutor.api.app:app", host=settings.host, port=settings.port, reload=args.reload, log_level="warning")
