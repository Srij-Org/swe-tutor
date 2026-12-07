"""App-wide settings, read from environment variables and the project's .env file."""

import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from swe_tutor.desktop import documents_dir

PROJECT_ROOT = Path(__file__).resolve().parents[2]

# What the app is called. It was SWE Tutor until it taught any subject; installs from before then keep
# their vault folder and Mac app names (below), so notes, Dock icons and folder permissions carry on.
APP_NAME = "Personal Tutor"
OLD_APP_NAME = "SWE Tutor"


def default_vault() -> Path:
    """Documents/Obsidian/Personal Tutor Brain, or the SWE Brain an older install already writes."""
    obsidian = documents_dir() / "Obsidian"
    old = obsidian / "SWE Brain"
    return old if old.exists() else obsidian / f"{APP_NAME} Brain"


def launcher_name() -> str:
    """The Mac app's name (scripts/make_launcher.sh): an older install keeps SWE Tutor.app. macOS lists
    folder permissions under it, so messages about them name this."""
    apps = Path.home() / "Applications"
    if (apps / f"{OLD_APP_NAME}.app").exists() and not (apps / f"{APP_NAME}.app").exists():
        return OLD_APP_NAME
    return APP_NAME
# Your API key and local overrides (gitignored). Tests point this at a temp file.
ENV_FILE = PROJECT_ROOT / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=PROJECT_ROOT / ".env",
        env_prefix="TUTOR_",
        extra="ignore",
    )

    # Read without the TUTOR_ prefix so the standard Anthropic variable works.
    anthropic_api_key: str | None = None

    data_dir: Path = PROJECT_ROOT / "data"
    curriculum_dir: Path = PROJECT_ROOT / "curriculum"
    frontend_dist: Path = PROJECT_ROOT / "frontend" / "dist"
    # In the real Documents folder (on Windows often inside OneDrive). A vault_dir you set is never moved.
    vault_dir: Path = Field(default_factory=default_vault)

    # Rewrite the whole vault in the background on start when note formats changed.
    vault_sync_on_start: bool = True
    # Prepare questions in background threads (tests switch this off and drain the queue by hand).
    background_workers: bool = True

    host: str = "127.0.0.1"
    port: int = 8765

    # A shared Postgres (Supabase) instead of the local SQLite file, so the phone sees the same data.
    database_url: str | None = None
    # local: the full app on the Mac. cloud: the phone's deployment (reviews only; no code, vault or workers).
    mode: Literal["local", "cloud"] = "local"
    timezone: str = "Europe/London"
    # The vault's git history, kept outside the vault (git and iCloud don't mix).
    vault_git_dir: Path | None = None
    # The vault's name in Obsidian, for obsidian:// links when vault_dir isn't on this machine.
    vault_name_override: str | None = None
    # Cloud sign-in: one password (scrypt hash, scripts/hash_password.py) and the cookie's signing key.
    auth_username: str = "me"
    auth_password_hash: str | None = None
    session_secret: str | None = None
    # Scheduled calls (Supabase pg_cron, Vercel cron) send this as a bearer token.
    cron_secret: str | None = None

    @property
    def db_path(self) -> Path:
        return self.data_dir / "tutor.db"

    @property
    def db_url(self) -> str:
        return self.database_url or f"sqlite:///{self.db_path}"

    @property
    def added_topics_path(self) -> Path:
        """Curriculum topics created for this learner (by catch-ups): their data, not the repo's."""
        return self.data_dir / "added-topics.yaml"

    @property
    def interviews_dir(self) -> Path:
        """Interview prep files: `inbox/` (job descriptions you drop in) and `profiles/` (each
        application's profile and starter questions, imported on start: engine/interview_import.py)."""
        return self.data_dir / "interviews"

    @property
    def repos_dir(self) -> Path:
        """Codebases you study: one folder per repo with its profile, track and question bank
        (written by a Claude Code run, imported on start: engine/repo_import.py), a clone when you
        gave a URL, and a private repo's local store (engine/repo_store.py)."""
        return self.data_dir / "repos"

    @property
    def vault_name(self) -> str:
        return self.vault_name_override or self.vault_dir.name


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if settings.anthropic_api_key is None:
        # ANTHROPIC_API_KEY from the shell wins, even when set to "" (that's how tests and demos
        # switch Claude off); otherwise read it from .env.
        if "ANTHROPIC_API_KEY" in os.environ:
            settings.anthropic_api_key = os.environ["ANTHROPIC_API_KEY"] or None
        else:
            from dotenv import dotenv_values

            settings.anthropic_api_key = dotenv_values(ENV_FILE).get("ANTHROPIC_API_KEY") or None
    if settings.cron_secret is None:
        settings.cron_secret = os.environ.get("CRON_SECRET") or None  # Vercel's name for it
    if settings.mode == "cloud" and "TUTOR_DATA_DIR" not in os.environ:
        settings.data_dir = Path("/tmp/tutor")  # the only place a serverless function can write
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    return settings


_KEY_LINE = re.compile(r"\s*(export\s+)?ANTHROPIC_API_KEY\s*=")


def save_api_key(key: str) -> None:
    """Put ANTHROPIC_API_KEY=key in .env, replacing any earlier one and keeping every other line.
    The file is readable only by you."""
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines() if ENV_FILE.exists() else []
    out, placed = [], False
    for line in lines:
        if _KEY_LINE.match(line):
            if not placed:
                out.append(f"ANTHROPIC_API_KEY={key}")
                placed = True
            continue
        out.append(line)
    if not placed:
        out.append(f"ANTHROPIC_API_KEY={key}")
    tmp = ENV_FILE.with_name(".env.swe-tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out) + "\n")
    os.replace(tmp, ENV_FILE)
