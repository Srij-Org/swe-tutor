"""Which new wrong ideas repeat ones already kept for a topic (engine/misconceptions.py)."""

from dataclasses import dataclass

from swe_tutor.db.models import Topic
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import MisconceptionMatches


@dataclass(frozen=True)
class Match:
    existing: int | None = None  # the id of the kept misconception it repeats
    earlier: int | None = None  # the index of an earlier new one in the same request it repeats


def match(topic: Topic, known: list[tuple[int, str]], new: list[str]) -> list[Match]:
    """One Match per new wording, in order. Ids or indexes the reply invents are ignored."""
    prompt = (f"Topic: {topic.name}\n\nAlready on the list:\n"
              + "\n".join(f"- id {i}: {text}" for i, text in known)
              + "\n\nNew, from recent answers:\n" + "\n".join(f"- index {k}: {text}" for k, text in enumerate(new)))
    reply = llm.structured("misconception_match", prompts.MISCONCEPTION_MATCHER, prompt, MisconceptionMatches,
                           max_tokens=2000, topic=topic.id)
    ids = {i for i, _ in known}
    out = [Match() for _ in new]
    for m in reply.matches:
        if 0 <= m.index < len(new):
            existing = m.existing_id if m.existing_id in ids else None
            earlier = m.same_as_new if existing is None and m.same_as_new is not None and 0 <= m.same_as_new < m.index else None
            out[m.index] = Match(existing, earlier)
    return out
