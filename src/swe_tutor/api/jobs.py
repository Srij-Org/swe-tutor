"""The long jobs running or finished (engine/jobs.py), for the header's list. The pages that start each have its own route."""

from typing import Any

from fastapi import APIRouter

from swe_tutor.engine import jobs

router = APIRouter()


@router.get("/jobs")
def list_jobs() -> list[dict[str, Any]]:
    return jobs.listing()


@router.post("/jobs/{job_id}/seen")
def seen(job_id: str) -> list[dict[str, Any]]:
    jobs.see(job_id)
    return jobs.listing()
