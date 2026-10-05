"""Curriculum research: Claude searches the web for skills the curriculum is missing.

Proposals are only suggestions. Approved topics are appended to
curriculum/custom/added-topics.yaml (never to the hand-written track files) and loaded
alongside them.
"""

from pathlib import Path

import yaml
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import read_tracks, sync_to_db
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.resources import WEB_SEARCH_TOOL
from swe_tutor.llm.schemas import CurriculumProposal, TopicProposal

CUSTOM_FILE = "custom/added-topics.yaml"


def research(graph: Graph, focus: str = "") -> CurriculumProposal:
    outline = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        names = ", ".join(f"{t} ({graph.topics[t].name})" for t in graph.track_topics(track.id))
        outline.append(f"## {track.id}: {track.name}\n{names}")
    request = (
        "Current curriculum (track id: name, then topic ids with names):\n\n" + "\n\n".join(outline) +
        (f"\n\nFocus the research on: {focus}" if focus.strip() else "") +
        "\n\nResearch what's missing, then list your proposals with track id, topic id, name, summary, "
        "prerequisite ids and rationale for each."
    )
    result = llm.text("curriculum_research", prompts.CURRICULUM_RESEARCHER,
                      [{"role": "user", "content": request}], tools=[WEB_SEARCH_TOOL])
    if not result.text.strip():
        raise LLMError("The research didn't produce any proposals. Try again.")
    proposal = llm.structured("resources", "Convert the curriculum proposals below into structured data. "
                              "Keep ids exactly as written.", result.text, CurriculumProposal, max_tokens=8000)
    # Drop anything that doesn't fit the existing graph.
    proposal.new_topics = [
        t for t in proposal.new_topics
        if t.track_id in graph.tracks and t.id not in graph.topics and all(p in graph.topics for p in t.prereq_ids)
    ]
    return proposal


def approve(db: Session, curriculum_dir: Path, topics: list[TopicProposal],
            additions: Path | None = None) -> dict[str, int]:
    new = [{"track": t.track_id, "id": t.id, "name": t.name, "summary": t.summary,
            "prereqs": t.prereq_ids, "rationale": t.rationale} for t in topics]
    # Validate the whole curriculum with the additions before writing anything.
    tracks = read_tracks(curriculum_dir, extra_custom=new, additions=additions)
    path = curriculum_dir / CUSTOM_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    data = (yaml.safe_load(path.read_text()) if path.exists() else None) or {"topics": []}
    data["topics"] += new
    path.write_text("# Topics added through curriculum research. Safe to edit by hand.\n"
                    + yaml.safe_dump(data, sort_keys=False, allow_unicode=True))
    return sync_to_db(db, tracks)
