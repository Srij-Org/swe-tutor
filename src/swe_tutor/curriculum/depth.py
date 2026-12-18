"""The learner's depth plan: a T-shape over a subject's curriculum (setting `depth_plan`, one per
subject, None by default).

Deep tracks are taken to `deep_level` (L4 analyse, or further where a topic already aims higher)
and weigh more on the frontier; every other track stops at `breadth_level`, but never below the
level a topic built on it needs. Breadth across the field, depth where you choose it: mastery
before moving on is what makes depth stick (Kulik et al., 1990), and finishing what's open keeps
it from spreading thin. `wip_limit` is how many topics may be open (started, below target) before
the daily plan stops opening new ones (engine/session.py pick_topics).

Applied whenever the curriculum syncs to the database (loader.sync_to_db), so everything that
reads a topic's target (frontier, stats, brain, vault) follows the plan without knowing about it.
Repo tracks and interview drills keep their own targets.
"""

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

KEYS = {"deep_tracks", "deep_level", "breadth_level", "deep_weight", "wip_limit"}
# Deep in everything is deep in nothing: each deep track is dozens of extra levels. A plan saved with
# more before this cap still applies until it's next changed.
MAX_DEEP_TRACKS = 4


def validate(plan: Any, known_tracks: set[str]) -> dict[str, Any] | None:
    """The plan as given, if it's well formed; ValueError otherwise."""
    if plan is None:
        return None
    if not isinstance(plan, dict) or set(plan) != KEYS:
        raise ValueError(f"A depth plan has exactly these keys: {', '.join(sorted(KEYS))}")
    if not isinstance(plan["deep_tracks"], list) or any(t not in known_tracks for t in plan["deep_tracks"]):
        raise ValueError("Deep tracks must be track ids from the curriculum")
    if len(set(plan["deep_tracks"])) > MAX_DEEP_TRACKS:
        raise ValueError(f"Pick at most {MAX_DEEP_TRACKS} deep tracks: the others still reach their own level")
    for key, low, high in (("deep_level", 3, 5), ("breadth_level", 1, 5)):
        if not (isinstance(plan[key], int) and low <= plan[key] <= high):
            raise ValueError(f"{key} must be a level from {low} to {high}")
    if not (isinstance(plan["deep_weight"], int | float) and 1 <= plan["deep_weight"] <= 3):
        raise ValueError("deep_weight must be between 1 and 3")
    if not (isinstance(plan["wip_limit"], int) and plan["wip_limit"] >= 1):
        raise ValueError("wip_limit must be at least 1")
    return plan


def effective_target(track_id: str, target: int, needed: int, plan: dict[str, Any] | None) -> int:
    """The target a topic aims at under the plan: `target` is the curriculum's, `needed` the highest
    level any topic built on it requires."""
    if not plan:
        return target
    if track_id in plan["deep_tracks"]:
        return max(target, plan["deep_level"])
    return max(min(target, plan["breadth_level"]), needed)


def apply(db: Session, tracks: list) -> None:
    """Rewrite topic targets and track weights from the curriculum (`tracks`, as just synced) and
    each track's subject's plan (every subject has its own). Run after every sync, so turning a plan
    off restores the curriculum's own."""
    from swe_tutor.curriculum.loader import is_drill_track, is_repo_track
    from swe_tutor.curriculum.subjects import SWE_ID
    from swe_tutor.db.models import Prerequisite, Topic, Track
    from swe_tutor.db.settings_store import get_setting

    plans: dict[str, Any] = {}
    needed: dict[str, int] = {}
    for prereq_id, level in db.execute(select(Prerequisite.prereq_id, Prerequisite.required_level)):
        needed[prereq_id] = max(needed.get(prereq_id, 0), level)
    for track in tracks:
        if is_repo_track(track.id) or is_drill_track(track.id):
            continue
        sid = getattr(track, "subject_id", None) or SWE_ID
        if sid not in plans:
            plans[sid] = get_setting(db, "depth_plan", subject=sid)
        plan = plans[sid]
        deep = bool(plan) and track.id in plan["deep_tracks"]
        row = db.get(Track, track.id)
        if row is not None:
            row.weight = track.weight * (plan["deep_weight"] if deep else 1)
        for topic in track.topics:
            t = db.get(Topic, topic.id)
            if t is not None:
                t.target_level = effective_target(track.id, topic.target_level, needed.get(topic.id, 0), plan)
    db.flush()
