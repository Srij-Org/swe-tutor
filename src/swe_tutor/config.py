"""App-wide settings, read from environment variables and the project's .env file."""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]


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
    vault_dir: Path = Path.home() / "Documents" / "Obsidian" / "SWE Brain"

    # Rewrite the whole vault in the background on start when note formats changed.
    vault_sync_on_start: bool = True
    # Prepare questions in background threads (tests switch this off and drain the queue by hand).
    background_workers: bool = True

    host: str = "127.0.0.1"
    port: int = 8765

    @property
    def db_path(self) -> Path:
        return self.data_dir / "tutor.db"

    @property
    def added_topics_path(self) -> Path:
        """Curriculum topics created for this learner (by catch-ups): their data, not the repo's."""
        return self.data_dir / "added-topics.yaml"

    @property
    def vault_name(self) -> str:
        return self.vault_dir.name


@lru_cache
def get_settings() -> Settings:
    import os

    settings = Settings()
    if settings.anthropic_api_key is None:
        # ANTHROPIC_API_KEY from the shell wins, even when set to "" (that's how tests and demos
        # switch Claude off); otherwise read it from .env.
        if "ANTHROPIC_API_KEY" in os.environ:
            settings.anthropic_api_key = os.environ["ANTHROPIC_API_KEY"] or None
        else:
            from dotenv import dotenv_values

            settings.anthropic_api_key = dotenv_values(PROJECT_ROOT / ".env").get("ANTHROPIC_API_KEY") or None
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    return settings
