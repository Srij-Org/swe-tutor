"""Open-book questions (llm/open_book.py): which are judged, what a card may say, and the bank run."""

import pytest
from sqlalchemy import select

from swe_tutor.db.models import Item, Topic
from swe_tutor.engine.session import item_payload
from swe_tutor.llm import generate, open_book
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import GeneratedItem, ItemBatch, OpenBookVerdict, OpenBookVerdicts

CARD = "| Flag | Meaning |\n|---|---|\n| `-z` | gzip |\n| `-x` | extract |\n| `-f FILE` | archive file |"


def _short(prompt: str, answer: str = "Use tar with the extract and gzip options on the archive.") -> GeneratedItem:
    return GeneratedItem(
        kind="short",
        difficulty=2,
        prompt=prompt,
        choices=[],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code="",
        tests="",
        reference_answer=answer,
        rubric=["extracts"],
        explanation="e",
        concepts=[],
    )


@pytest.fixture
def topic(db) -> Topic:
    return db.scalars(
        select(Topic).where(Topic.track_id.notlike("repo-%"), Topic.track_id != "interviewing").order_by(Topic.id)
    ).first()


@pytest.fixture
def judging(monkeypatch):
    """The judge switched on, answering from `verdicts` (by question number); `asked` holds each request."""
    monkeypatch.setattr(open_book, "JUDGE", True)
    verdicts: dict[int, OpenBookVerdict] = {}
    asked: list[str] = []

    def fake(purpose, system, prompt, output, **kw):
        assert purpose == "open_book" and output is OpenBookVerdicts
        asked.append(prompt)
        return OpenBookVerdicts(verdicts=list(verdicts.values()))

    monkeypatch.setattr(llm, "structured", fake)
    return verdicts, asked


def test_new_questions_the_judge_picks_are_stored_open_book_with_their_card(db, topic, judging):
    verdicts, asked = judging
    verdicts[1] = OpenBookVerdict(index=1, open_book=True, why="flag letters are looked up", reference=CARD)
    verdicts[2] = OpenBookVerdict(index=2, open_book=False, why="the idea is the point", reference="")
    batch = ItemBatch(items=[_short("Unpack logs.tar.gz into the current folder."), _short("What is a tarball for?")])
    rows = generate.store_items(db, topic.id, 2, ["short"], batch, "m", track_id=topic.track_id)
    assert len(asked) == 1  # one request for the whole batch
    assert rows[0].data["open_book"] == {"reference": CARD, "why": "flag letters are looked up"}
    assert "open_book" not in rows[1].data
    shown = item_payload(rows[0])
    assert shown["reference"] == CARD and "reference_answer" not in shown
    assert "reference" not in item_payload(rows[1])


def test_a_card_that_gives_the_answer_away_keeps_the_question_closed_book(db, topic, judging):
    verdicts, _ = judging
    answer = "Run tar -xzf logs.tar.gz, which extracts the gzip archive into the current folder."
    verdicts[1] = OpenBookVerdict(
        index=1,
        open_book=True,
        why="w",
        reference=f"{CARD}\n\nRun tar -xzf logs.tar.gz, which extracts the gzip archive.",
    )
    rows = generate.store_items(
        db, topic.id, 2, ["short"], ItemBatch(items=[_short("Unpack it.", answer)]), "m", track_id=topic.track_id
    )
    assert "open_book" not in rows[0].data


def test_leaks_spots_the_right_option_and_the_expected_output():
    mcq = Item(kind="mcq", prompt="p", data={"choices": ["git rebase --onto main", "git merge"], "answer_index": 0})
    assert open_book.leaks(mcq, "Use `git rebase --onto main` here") == "the right option"
    assert open_book.leaks(mcq, CARD) == ""
    num = Item(kind="numeric", prompt="p", data={"expected_output": "8"})
    assert open_book.leaks(num, "a page is 4 KiB; there are 8 of them") == "the expected answer"
    assert open_book.leaks(num, "a page is 4 KiB; 1 KiB is 1024 bytes") == ""


def test_a_judge_that_cant_run_leaves_questions_closed_book(db, topic, monkeypatch):
    monkeypatch.setattr(open_book, "JUDGE", True)

    def down(*a, **kw):
        raise LLMError("budget spent")

    monkeypatch.setattr(llm, "structured", down)
    rows = generate.store_items(
        db, topic.id, 2, ["short"], ItemBatch(items=[_short("Unpack it.")]), "m", track_id=topic.track_id
    )
    assert rows and "open_book" not in rows[0].data


def test_phone_interview_and_codebase_questions_are_never_judged_and_open_book_ones_stay_off_the_phone(topic):
    plain = Item(topic_id=topic.id, kind="short", prompt="p", data={})
    assert open_book.eligible(plain, topic.track_id)
    assert not open_book.eligible(Item(topic_id=topic.id, kind="short", prompt="p", data={"format": "phone"}))
    assert not open_book.eligible(Item(topic_id=topic.id, kind="short", prompt="p", data={}, application_id=1))
    assert not open_book.eligible(Item(topic_id=topic.id, kind="short", prompt="p", data={}, repo_id=1))
    assert not open_book.eligible(plain, "interviewing")
    tagged = Item(
        kind="mcq",
        prompt="Which?",
        data={"choices": ["a", "b"], "answer_index": 0, "open_book": {"reference": CARD, "why": "w"}},
    )
    assert generate.phone_fit(Item(kind="mcq", prompt="Which?", data={"choices": ["a", "b"]}), "")
    assert not generate.phone_fit(tagged, "")


def test_the_bank_run_reports_without_writing_then_applies_and_undoes(db, topic, judging):
    verdicts, asked = judging
    items = [
        Item(topic_id=topic.id, level=2, kind="short", prompt=f"Question {k}", data={"reference_answer": "r"})
        for k in range(12)
    ]
    db.add_all(items)
    db.flush()
    rows = open_book.candidates(db, topic=topic.id)
    ours = [r for r in rows if r[0].id in {it.id for it in items}]
    assert len(ours) == 12
    verdicts[1] = OpenBookVerdict(index=1, open_book=True, why="w", reference=CARD)
    report = open_book.judge_bank(ours, workers=1)
    assert len(asked) == 2  # ten questions per request
    assert all("open_book" not in it.data for it in items)  # a dry run writes nothing
    marked_rows = [r for r in report if r["open_book"]]
    assert len(marked_rows) == 2 and all(r["reference"] == CARD for r in marked_rows)

    items[10].prompt = "Changed since the report"
    ids, refused = open_book.apply_report(db, report)
    assert ids == [items[0].id] and refused == [(items[10].id, "changed or gone since the report")]
    assert items[0].data["open_book"]["reference"] == CARD
    assert items[0].id not in {it.id for it, _ in open_book.candidates(db, topic=topic.id)}  # judged once
    assert open_book.undo(db, ids) == 1 and "open_book" not in items[0].data


def test_a_report_written_outside_the_app_has_its_cards_checked_again_when_applied(db, topic):
    """The `open-book` skill fills in exported rows in a Claude Code session; apply trusts none of it."""
    items = [Item(topic_id=topic.id, level=3, kind="mcq", prompt=f"Which flag? {k}",
                  data={"choices": ["tar -xzf", "tar -czf"], "answer_index": 0}) for k in range(2)]
    db.add_all(items)
    db.flush()
    rows = open_book.export_rows([(it, topic.track_id) for it in items])
    assert rows[0]["question"].startswith(f"## Question {items[0].id}") and "Correct option: A" in rows[0]["question"]
    rows[0].update(judged=True, open_book=True, why="w", reference=CARD)
    rows[1].update(judged=True, open_book=True, why="w", reference="Use `tar -xzf` to unpack it.")
    ids, refused = open_book.apply_report(db, rows)
    assert ids == [items[0].id] and refused == [(items[1].id, "its card gives away the right option")]


def test_a_spread_sample_takes_one_from_each_track_and_level_in_turn():
    rows = [(Item(id=k, level=lvl, kind="short", prompt="p"), track)
            for k, (track, lvl) in enumerate([("a", 1)] * 5 + [("a", 3)] * 2 + [("b", 2)] * 3)]
    picked = open_book.spread(rows, 5)
    assert [(t, it.level) for it, t in picked] == [("a", 1), ("a", 3), ("b", 2), ("a", 1), ("a", 3)]
