"""The Mathematics subject that ships in curriculum/subjects/mathematics/."""

import re

import pytest

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum import contrasts, misbeliefs, subjects
from swe_tutor.curriculum.check import check_subject
from swe_tutor.curriculum.loader import read_tracks
from swe_tutor.llm import generate

CURRICULUM = PROJECT_ROOT / "curriculum"
FOLDER = CURRICULUM / "subjects" / "mathematics"
SWE_WORDS = re.compile(r"engineer|software|python|leetcode|\bcode\b|machine learning|numpy", re.I)


def tracks():
    return [t for t in read_tracks(CURRICULUM) if t.subject_id == "mathematics"]


def test_the_pack_is_complete_and_valid():
    assert check_subject(FOLDER, CURRICULUM) == []
    assert len(tracks()) == 10 and sum(len(t.topics) for t in tracks()) >= 70
    ids = {t.id for tr in tracks() for t in tr.topics}
    pairs = [p for p in contrasts.read(CURRICULUM) if set(p.topics) <= ids]
    wrong = [m for m in misbeliefs.read(CURRICULUM) if set(m.topics) <= ids]
    assert len(pairs) >= 20 and len(wrong) >= 30


def test_it_is_maths_through_and_through():
    assert subjects.find("mathematics").features == ()
    for path in FOLDER.rglob("*.yaml"):
        text = "\n".join(line for line in path.read_text().splitlines() if not line.startswith("#"))
        assert not SWE_WORDS.findall(text), path.name
    for track in tracks():
        assert subjects.is_maths(track.id)
        assert all(t.language == "none" for t in track.topics)


def test_it_stands_on_its_own():
    """Nothing in it waits for a topic of another subject."""
    ids = {t.id for tr in tracks() for t in tr.topics}
    assert {p.prereq_id for tr in tracks() for t in tr.topics for p in t.prereqs} <= ids


@pytest.mark.parametrize("start", ["mth-proof", "mth-calculus", "mth-linear"])
def test_every_start_has_somewhere_to_start(start):
    track = next(t for t in tracks() if t.id == start)
    assert start in subjects.find("mathematics").starts and any(not t.prereqs for t in track.topics)
    assert generate.kinds_for(start, 2, diagnostic=True)
