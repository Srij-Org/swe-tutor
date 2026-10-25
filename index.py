"""The phone's deployment on Vercel (TUTOR_MODE=cloud): Vercel serves this FastAPI app.

The Mac never uses this file (it runs `uv run tutor`). See docs/PHONE.md for how it's deployed.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))  # in case the package isn't installed

from swe_tutor.api.app import app  # noqa: E402,F401
