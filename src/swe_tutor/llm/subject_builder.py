"""A new subject from what the learner wants to learn: Claude drafts its map, the app checks it.

The draft is a subject folder (curriculum/README.md "Subjects") written to
`data/subject-drafts/<slug>/`, where the curriculum never reads it, with a `status.json` the page
polls. One Claude call drafts the whole map; mechanical fixes (`tidy`) handle what needs no
judgement (ids, name clashes, links to topics that don't exist), and anything the check still finds
goes back to Claude once. Whatever survives that is repaired by rule (`repair`), so a draft is
always usable. The learner can rename it, remove topics or make it lighter or deeper, then add it:
it moves to `data/subjects/<slug>/`, joins the curriculum and is switched on.

The same files can be written in Claude Code with the `subject-profile` skill.
"""

import json
import re
import shutil
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy.orm import Session

from swe_tutor import scope
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.check import _others, check_subject
from swe_tutor.engine import jobs
from swe_tutor.llm import prompts
from swe_tutor.llm.client import PRICES, LLMError, llm, subscription_on
from swe_tutor.llm.schemas import DraftConcept, DraftPrereq, SubjectDraft

DRAFTS_DIR = "subject-drafts"
STATUS = "status.json"
PURPOSE = "subject_builder"
# How big a map each depth asks for (tracks, topics), and the reply's rough size in tokens.
DEPTHS = {
    "light": ("4-6 tracks and 20-30 topics", 16000),
    "standard": ("7-10 tracks and 40-60 topics", 26000),
    "deep": ("10-14 tracks and 70-90 topics", 36000),
}
REQUEST_TOKENS = 3000
JOB = "subject_draft"  # drafting one is a long job you can leave (engine/jobs.py)


class DraftError(ValueError):
    """Something about a draft the page should show."""


def drafts_dir(data_dir: Path) -> Path:
    return data_dir / DRAFTS_DIR


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:30].strip("-") or "subject"


# ---------------------------------------------------------------- cost


def estimate(depth: str) -> dict[str, Any]:
    """Roughly what drafting a subject costs: one call, sometimes a second to fix it."""
    if depth not in DEPTHS:
        raise DraftError(f"depth must be one of {', '.join(DEPTHS)}")
    if subscription_on():
        return {"usd": 0.0, "subscription": True}
    model = llm._config(PURPOSE)[0]
    inp, out, _, _ = PRICES.get(model, PRICES["claude-opus-5-5"])
    reply = DEPTHS[depth][1]
    usd = ((REQUEST_TOKENS + 1500) * inp + reply * out) / 1_000_000
    return {"usd": round(usd, 2), "high": round(usd * 2, 2), "subscription": False}


# ---------------------------------------------------------------- status


def _status_path(folder: Path) -> Path:
    return folder / STATUS


def read_status(folder: Path) -> dict[str, Any]:
    path = _status_path(folder)
    if not path.exists():
        raise DraftError("No such draft")
    status = json.loads(path.read_text(encoding="utf-8"))
    if status.get("state") == "writing" and not jobs.running(JOB, folder.name):
        status |= {"state": "failed", "error": jobs.STOPPED}
    return status


def _set_status(folder: Path, **changes: Any) -> dict[str, Any]:
    path = _status_path(folder)
    status = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    status |= changes
    path.write_text(json.dumps(status, indent=1), encoding="utf-8", newline="\n")
    return status


# ---------------------------------------------------------------- drafting


def request_text(what: str, why: str, known: str, depth: str) -> str:
    size, _ = DEPTHS[depth]
    return (
        f"What the learner wants to learn: {what.strip()}\n"
        f"Why: {why.strip() or '(not said)'}\n"
        f"What they already know: {known.strip() or '(nothing said: assume they are new to it)'}\n\n"
        f"Draft the subject with {size} in all, no more. Order tracks and topics so prerequisites come first."
    )


def start(
    data_dir: Path, curriculum_dir: Path, what: str, why: str = "", known: str = "", depth: str = "standard"
) -> str:
    """Begin drafting a subject; returns the draft's slug. The work runs in the background."""
    if not what.strip():
        raise DraftError("Say what you'd like to learn")
    if depth not in DEPTHS:
        raise DraftError(f"depth must be one of {', '.join(DEPTHS)}")
    taken = {s.id for s, _, _ in subjects.subject_dirs(curriculum_dir, data_dir)}
    base = slugify(what)
    slug, n = base, 2
    while slug in taken or (drafts_dir(data_dir) / slug).exists():
        slug, n = f"{base}-{n}", n + 1
    folder = drafts_dir(data_dir) / slug
    folder.mkdir(parents=True)
    request = {"what": what, "why": why, "known": known, "depth": depth}
    _set_status(
        folder,
        slug=slug,
        state="writing",
        request=request,
        error="",
        problems=[],
        started=datetime.now(UTC).isoformat(),
    )
    with scope.use(None):  # it isn't about the subject you're in
        jobs.start(JOB, partial(build, folder, curriculum_dir, data_dir), about=slug, title=what)
    return slug


def build(folder: Path, curriculum_dir: Path, data_dir: Path) -> None:
    """Draft the subject in `folder` (its status says what was asked), check it, fix it."""
    request = read_status(folder)["request"]
    try:
        text = request_text(request["what"], request.get("why", ""), request.get("known", ""), request["depth"])
        draft = llm.structured(PURPOSE, prompts.SUBJECT_BUILDER, text, SubjectDraft, max_tokens=48000)
        problems = _write_checked(folder, draft, curriculum_dir, data_dir)
        if problems:
            fix = (
                f"{text}\n\nYour draft:\n{draft.model_dump_json()}\n\nThe app's check found these problems. "
                "Return the whole subject again with them fixed and nothing else changed:\n"
                + "\n".join(f"- {p}" for p in problems[:60])
            )
            draft = llm.structured(PURPOSE, prompts.SUBJECT_BUILDER, fix, SubjectDraft, max_tokens=48000)
            problems = _write_checked(folder, draft, curriculum_dir, data_dir)
        if problems:
            draft = repair(draft)
            problems = _write_checked(folder, draft, curriculum_dir, data_dir)
        _set_status(
            folder,
            state="ready" if not problems else "failed",
            problems=problems,
            error="" if not problems else "The draft still has problems. Try again, or describe it differently.",
        )
    except LLMError as e:
        _set_status(folder, state="failed", error=str(e))
        raise
    except Exception as e:  # the page must never wait on a thread that died
        _set_status(folder, state="failed", error=f"Drafting failed: {e}")
        raise


def _write_checked(folder: Path, draft: SubjectDraft, curriculum_dir: Path, data_dir: Path) -> list[str]:
    tidy(draft, folder.name, curriculum_dir, data_dir)
    write_files(folder, draft)
    return check_subject(folder, curriculum_dir, data_dir)


# ---------------------------------------------------------------- mechanical fixes


def _unique(value: str, taken: set[str], suffix: str) -> str:
    """`value`, or with `suffix` (then a number) added until it's not in `taken` (lowercased)."""
    out, n = value, 2
    while out.lower() in taken:
        out = f"{value}{suffix}" if n == 2 else f"{value}{suffix}{n - 1}"
        n += 1
    taken.add(out.lower())
    return out


def tidy(draft: SubjectDraft, slug: str, curriculum_dir: Path, data_dir: Path) -> None:
    """Fix by rule what needs no judgement: ids in the subject's own namespace and unique beside
    every other subject, names that clash, links to topics that don't exist, out-of-range depths."""
    others, other_concepts = _others(curriculum_dir, data_dir, slug)
    prefix = re.sub(r"[^a-z]", "", draft.prefix.lower())[:4] or slug[:3]
    draft.prefix = prefix
    taken_ids = {t.id for tr in others for t in tr.topics} | {tr.id for tr in others}
    taken_names = {t.name.lower() for tr in others for t in tr.topics}
    concept_ids = {c.id for c in other_concepts}
    concept_names = {c.name.lower() for c in other_concepts}

    def own_id(raw: str, extra: str = "") -> str:
        base = slugify(raw)
        if not base.startswith(f"{prefix}{extra}-"):
            base = f"{prefix}{extra}-{base}"
        return base

    renamed: dict[str, str] = {}
    for track in draft.tracks:
        new = _unique(own_id(track.id), taken_ids, "-")
        renamed[track.id] = new
        track.id = new
        for topic in track.topics:
            new = _unique(own_id(topic.id), taken_ids, "-")
            renamed[topic.id] = new
            topic.id = new
            topic.name = _unique(" ".join(topic.name.split()) or topic.id, taken_names, f" ({draft.name})")
            topic.target_level = min(max(topic.target_level, 2), 4)
    order = [t.id for tr in draft.tracks for t in tr.topics]
    position = {t: i for i, t in enumerate(order)}
    for track in draft.tracks:
        for topic in track.topics:
            seen: dict[str, int] = {}
            for p in topic.prereqs:
                pid = renamed.get(p.id, p.id)
                if pid in position and pid != topic.id:
                    seen[pid] = min(max(p.level, 1), 2)
            topic.prereqs = [DraftPrereq(id=k, level=v) for k, v in seen.items()]
            topic.key_terms = [k for k in topic.key_terms if k.strip()][:6]
    draft.starts = [renamed.get(s, s) for s in draft.starts if renamed.get(s, s) in {tr.id for tr in draft.tracks}]
    if not draft.starts and draft.tracks:
        draft.starts = [draft.tracks[0].id]
    known = set(position)
    for c in draft.concepts:
        c.id = _unique(own_id(c.id, "c"), concept_ids, "-")
        c.name = _unique(" ".join(c.name.split()), concept_names | taken_names, " (idea)")
        c.topics = [renamed.get(t, t) for t in dict.fromkeys(c.topics) if renamed.get(t, t) in known]
    draft.concepts = [c for c in draft.concepts if c.topics]
    pair_ids: set[str] = set()
    anchors: set[str] = set()
    pairs = []
    for p in draft.contrasts:
        p.anchor = renamed.get(p.anchor, p.anchor)
        p.topics = [renamed.get(t, t) for t in dict.fromkeys(p.topics) if renamed.get(t, t) in known]
        if p.anchor not in p.topics or p.anchor in anchors or not 2 <= len(set(p.labels)) <= 3:
            continue
        anchors.add(p.anchor)
        p.id = _unique(own_id(p.id, "p"), pair_ids, "-")
        pairs.append(p)
    draft.contrasts = pairs
    mis_ids: set[str] = set()
    for m in draft.misconceptions:
        m.id = _unique(own_id(m.id, "m"), mis_ids, "-")
        m.topics = [renamed.get(t, t) for t in dict.fromkeys(m.topics) if renamed.get(t, t) in known]
    draft.misconceptions = [m for m in draft.misconceptions if m.topics and m.belief and m.why and m.correct]


def repair(draft: SubjectDraft) -> SubjectDraft:
    """The last resort, when Claude's fix still fails the check: prerequisites only on earlier
    topics (no cycles), and a topic no concept lists joins its track's own concept."""
    seen: set[str] = set()
    for track in draft.tracks:
        for topic in track.topics:
            topic.prereqs = [p for p in topic.prereqs if p.id in seen]
            seen.add(topic.id)
    covered = {t for c in draft.concepts for t in c.topics}
    for track in draft.tracks:
        loose = [t.id for t in track.topics if t.id not in covered]
        if loose:
            draft.concepts.append(
                DraftConcept(
                    id=f"{track.id}-core",
                    name=f"Core ideas of {track.name.lower()}",
                    definition=track.description,
                    topics=loose,
                )
            )
    return draft


# ---------------------------------------------------------------- files


def _dump(path: Path, data: Any, header: str = "") -> None:
    path.write_text(header + yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=100), encoding="utf-8", newline="\n")


def write_files(folder: Path, draft: SubjectDraft) -> None:
    """The draft as a subject folder, in the format the curriculum reads."""
    tracks_dir = folder / "tracks"
    if tracks_dir.exists():
        shutil.rmtree(tracks_dir)
    tracks_dir.mkdir(parents=True)
    _dump(
        folder / subjects.SUBJECT_FILE,
        {
            "id": folder.name,
            "name": draft.name,
            "description": draft.description,
            "style": draft.style,
            "field": draft.field.lower() or draft.name.lower(),
            "goal": draft.goal,
            "starts": draft.starts,
            "features": [],
            "order": 10,
            "prefix": draft.prefix,
        },
    )
    for i, track in enumerate(draft.tracks, start=1):
        data: dict[str, Any] = {"id": track.id, "name": track.name, "description": track.description, "order": i}
        if track.practice:
            data["practice"] = track.practice
        data["topics"] = [
            {
                "id": t.id,
                "name": t.name,
                "summary": t.summary,
                "prereqs": [f"{p.id}@{p.level}" for p in t.prereqs],
                "target_level": t.target_level,
                "concepts": t.key_terms,
            }
            for t in track.topics
        ]
        _dump(tracks_dir / f"{i:02d}-{track.id}.yaml", data)
    _dump(folder / "concepts.yaml", {"concepts": [c.model_dump() for c in draft.concepts]})
    _dump(folder / "contrasts.yaml", {"pairs": [p.model_dump() for p in draft.contrasts]})
    _dump(folder / "misconceptions.yaml", {"misconceptions": [m.model_dump() for m in draft.misconceptions]})


def _load(path: Path, key: str) -> list[dict]:
    return (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get(key) or [] if path.exists() else []


def preview(folder: Path) -> dict[str, Any]:
    """What the page shows: the status and, once written, the subject and its tracks and topics."""
    status = read_status(folder)
    out: dict[str, Any] = {k: status.get(k) for k in ("slug", "state", "error", "problems", "request")}
    if not (folder / subjects.SUBJECT_FILE).exists():
        return out | {"subject": None, "tracks": []}
    subject = yaml.safe_load((folder / subjects.SUBJECT_FILE).read_text(encoding="utf-8")) or {}
    tracks = []
    for path in sorted((folder / "tracks").glob("*.yaml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        tracks.append(
            {
                "id": data["id"],
                "name": data["name"],
                "description": data.get("description", ""),
                "topics": [
                    {
                        "id": t["id"],
                        "name": t["name"],
                        "summary": t.get("summary", ""),
                        "target_level": t.get("target_level", 3),
                    }
                    for t in data.get("topics", [])
                ],
            }
        )
    return out | {
        "subject": {k: subject.get(k, "") for k in ("name", "description", "style", "goal")},
        "tracks": tracks,
        "counts": {
            "topics": sum(len(t["topics"]) for t in tracks),
            "misconceptions": len(_load(folder / "misconceptions.yaml", "misconceptions")),
            "contrasts": len(_load(folder / "contrasts.yaml", "pairs")),
        },
    }


# ---------------------------------------------------------------- the learner's changes


def _ready(folder: Path) -> None:
    if read_status(folder).get("state") not in ("ready", "failed") or not (folder / "tracks").is_dir():
        raise DraftError("This draft is still being written")


def _recheck(folder: Path, curriculum_dir: Path, data_dir: Path) -> dict[str, Any]:
    problems = check_subject(folder, curriculum_dir, data_dir)
    return _set_status(
        folder,
        state="ready" if not problems else "failed",
        problems=problems,
        error="" if not problems else "The draft has problems to fix before it can be added.",
    )


def rename(folder: Path, name: str, curriculum_dir: Path, data_dir: Path) -> dict[str, Any]:
    _ready(folder)
    if not name.strip():
        raise DraftError("Give the subject a name")
    path = folder / subjects.SUBJECT_FILE
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    data["name"] = " ".join(name.split())
    _dump(path, data)
    return _recheck(folder, curriculum_dir, data_dir)


def remove_topic(folder: Path, topic_id: str, curriculum_dir: Path, data_dir: Path) -> dict[str, Any]:
    """Take a topic out, with every link to it: prerequisites, concepts, pairs, misconceptions, and
    its track if it was the last one there."""
    _ready(folder)
    found = False
    tracks_left = []
    for path in sorted((folder / "tracks").glob("*.yaml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        before = len(data.get("topics", []))
        data["topics"] = [t for t in data.get("topics", []) if t["id"] != topic_id]
        found |= len(data["topics"]) != before
        for t in data["topics"]:
            t["prereqs"] = [p for p in t.get("prereqs", []) if str(p).split("@")[0] != topic_id]
        if data["topics"]:
            _dump(path, data)
            tracks_left.append(data["id"])
        else:
            path.unlink()
    if not found:
        raise DraftError(f"No topic {topic_id} in this draft")
    if not tracks_left:
        raise DraftError("That's the last topic: delete the draft instead")
    concepts = [
        {**c, "topics": [t for t in c.get("topics", []) if t != topic_id]}
        for c in _load(folder / "concepts.yaml", "concepts")
    ]
    _dump(folder / "concepts.yaml", {"concepts": [c for c in concepts if c["topics"]]})
    pairs = [p for p in _load(folder / "contrasts.yaml", "pairs") if topic_id not in p.get("topics", [])]
    _dump(folder / "contrasts.yaml", {"pairs": pairs})
    wrong = [
        {**m, "topics": [t for t in m.get("topics", []) if t != topic_id]}
        for m in _load(folder / "misconceptions.yaml", "misconceptions")
    ]
    _dump(folder / "misconceptions.yaml", {"misconceptions": [m for m in wrong if m["topics"]]})
    path = folder / subjects.SUBJECT_FILE
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    data["starts"] = [s for s in data.get("starts", []) if s in tracks_left] or tracks_left[:1]
    _dump(path, data)
    return _recheck(folder, curriculum_dir, data_dir)


def change_depth(folder: Path, direction: str, curriculum_dir: Path, data_dir: Path) -> dict[str, Any]:
    """Every topic one level lighter or deeper (between 2, explain, and 4, analyse)."""
    _ready(folder)
    step = {"lighter": -1, "deeper": 1}.get(direction)
    if step is None:
        raise DraftError("Choose lighter or deeper")
    for path in sorted((folder / "tracks").glob("*.yaml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        for t in data.get("topics", []):
            t["target_level"] = min(max(int(t.get("target_level", 3)) + step, 2), 4)
        _dump(path, data)
    return _recheck(folder, curriculum_dir, data_dir)


def discard(folder: Path) -> None:
    read_status(folder)
    shutil.rmtree(folder)


def add(db: Session, folder: Path, curriculum_dir: Path, data_dir: Path) -> dict[str, Any]:
    """Move a checked draft into your subjects, sync it and start studying it."""
    from swe_tutor.curriculum.loader import read_tracks, sync_to_db
    from swe_tutor.db.settings_store import set_setting

    _ready(folder)
    problems = check_subject(folder, curriculum_dir, data_dir)
    if problems:
        _set_status(folder, state="failed", problems=problems)
        raise DraftError("This draft has problems to fix before it can be added")
    target = data_dir / subjects.SUBJECTS_DIR / folder.name
    if target.exists():
        raise DraftError(f"You already have a subject called {folder.name}")
    target.parent.mkdir(parents=True, exist_ok=True)
    _status_path(folder).unlink()
    shutil.move(str(folder), str(target))
    counts = sync_to_db(db, read_tracks(curriculum_dir, additions=data_dir / "added-topics.yaml"))
    active = subjects.active(db)
    if folder.name not in active:
        set_setting(db, "active_subjects", [*active, folder.name])
    return {"id": folder.name, **counts}
