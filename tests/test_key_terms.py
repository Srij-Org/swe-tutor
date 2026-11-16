"""Key terms (engine/key_terms.py): a design question's building blocks are checked, with a card, before
you're asked to piece them together; and rung 1 asks a section of the application's own questions."""

import textwrap

import pytest
from test_interview_ramp import answer, content, marker, queued, teach_everything  # noqa: F401

from swe_tutor.db.models import Item, JobApplication
from swe_tutor.engine import interview, interview_import, key_terms, mastery
from swe_tutor.engine import session as study

PROFILE = textwrap.dedent("""
    company: Gamma
    role: Platform Engineer
    profile:
      summary: One design round.
      rounds:
        - {type: design, count: 1, minutes: 45}
    key_terms:
      - id: token-bucket
        name: Token bucket
        card: A bucket refills at a steady rate; each request takes a token, and an empty bucket means wait.
      - id: http-429
        name: HTTP 429
        card: The status code for "too many requests", usually sent with a Retry-After header.
    questions:
      - import_key: g-t1
        round: knowledge
        topic_id: be-api-design
        kind: short
        prompt: What does a token bucket do with a burst of requests?
        reference_answer: Lets a burst through up to the bucket's size, then limits to the refill rate.
        interview:
          term: token-bucket
          points: [{point: "Bursts pass up to the bucket size", dimension: accuracy, tier: 1}]
      - import_key: g-t2
        round: knowledge
        topic_id: be-api-design
        kind: short
        prompt: A token bucket holds 10 tokens and refills 1 a second. How many requests pass in the first second?
        reference_answer: About 11 - the 10 stored, plus one refilled.
        interview:
          term: token-bucket
          points: [{point: "The stored tokens plus the refill", dimension: accuracy, tier: 1}]
      - import_key: g-h1
        round: knowledge
        topic_id: be-api-design
        kind: short
        prompt: What should a client do when it gets a 429?
        reference_answer: Back off and retry after the time in Retry-After.
        interview:
          term: http-429
          points: [{point: "Back off and retry after Retry-After", dimension: accuracy, tier: 1}]
""")
SET = textwrap.dedent("""
      - import_key: g-d1-{n}
        round: design
        set: g-d1
        stage: {n}
        topic_id: ds-design-process
        kind: short
        prompt: "Gamma's rate limiter, section {n}."
        reference_answer: Model answer {n}.
        interview:
          needs: {needs}
          points: [{{point: "Section {n} done", dimension: requirements, tier: 1}}]
""")


def write_profile(tmp_path, needs0="[token-bucket, http-429]", extra=""):
    folder = tmp_path / "profiles"
    folder.mkdir(exist_ok=True)
    stages = "".join(SET.format(n=n, needs=needs0 if n == 0 else "[]") for n in range(5))
    (folder / "gamma.yaml").write_text(PROFILE + textwrap.indent(stages + extra, "  "))
    return folder


@pytest.fixture
def gamma(db, graph, content, tmp_path):  # noqa: F811
    report = interview_import.import_profiles(db, graph, write_profile(tmp_path))
    assert report.errors == [] and report.questions_added == 8
    return db.query(JobApplication).filter_by(slug="gamma").one()


def by_key(db, key) -> Item:
    return next(i for i in db.query(Item).all() if i.data.get("import_key") == key)


def test_the_import_keeps_each_terms_card_and_what_a_question_needs(db, gamma):
    check = by_key(db, "g-t1")
    assert check.data["interview"]["term"] == {
        "id": "token-bucket",
        "name": "Token bucket",
        "card": check.data["interview"]["term"]["card"],
    }
    assert by_key(db, "g-d1-0").data["interview"]["needs"] == ["token-bucket", "http-429"]
    assert "needs" not in by_key(db, "g-d1-1").data["interview"]


def test_bad_key_terms_are_reported(db, graph, tmp_path):
    bad = textwrap.dedent("""
          - import_key: g-x
            round: knowledge
            topic_id: be-api-design
            kind: short
            prompt: What's a leaky bucket?
            reference_answer: A queue drained at a fixed rate.
            interview:
              term: leaky-bucket
              points: [{point: "Drained at a fixed rate", dimension: accuracy, tier: 1}]
    """)
    folder = write_profile(tmp_path, needs0="[token-bucket, sliding-window]", extra=bad)
    text = (folder / "gamma.yaml").read_text()
    unchecked = "  - {id: unchecked, name: Unchecked, card: Nobody asks about this.}\nquestions:\n"
    (folder / "gamma.yaml").write_text(text.replace("questions:\n", unchecked, 1))
    report = interview_import.import_profiles(db, graph, folder)
    messages = [str(e) for e in report.errors] + [str(w) for w in report.warnings]
    assert any("g-x" in m and "interview.term must be one of the file's key_terms" in m for m in messages)
    assert any("needs 'sliding-window'" in m for m in messages)
    assert any("key_terms[unchecked]" in m and "isn't checked" in m for m in messages)


def test_a_term_needed_without_a_check_is_an_error(db, graph, tmp_path):
    folder = write_profile(tmp_path)
    text = (folder / "gamma.yaml").read_text()
    start = text.index("  - import_key: g-h1")
    (folder / "gamma.yaml").write_text(text[:start] + text[text.index("  - import_key: g-d1-0") :])
    report = interview_import.import_profiles(db, graph, folder)
    assert any("key_terms[http-429]" in str(e) and "no check question" in str(e) for e in report.errors)


def test_a_changed_file_updates_what_imported_questions_need(db, graph, gamma, tmp_path):
    interview_import.import_profiles(db, graph, write_profile(tmp_path, needs0="[http-429]"))
    assert by_key(db, "g-d1-0").data["interview"]["needs"] == ["http-429"]


def current_item(db, s) -> Item:
    return db.get(Item, s.state["current"]["item_id"])


def first_interview(s) -> dict:
    return next(st for st in queued(s) if st["type"] == "interview")


def test_rung_one_asks_the_applications_own_question_after_its_key_terms(db, gamma, marker):  # noqa: F811
    teach_everything(db)
    s = interview.start_drill(db, gamma)
    q = [st for st in queued(s) if st["type"] == "interview"]
    # Its terms are checked first, one question each; the design section waits.
    assert [st.get("term") for st in q] == ["token-bucket", "http-429"]
    assert all(st.get("rung") is None for st in q)

    step = study.current(db, s)
    card = step["interview"]["key_term"]
    assert (card["name"], card["got"]) == ("Token bucket", False) and card["card"].startswith("A bucket")
    answer(db, s)
    step = study.current(db, s)
    assert step["interview"]["key_term"]["id"] == "http-429"
    answer(db, s)

    # Both got: now the section, of Gamma's own question rather than a practice one.
    step = study.current(db, s)
    item = current_item(db, s)
    assert item.data.get("import_key") == "g-d1-0" and step["interview"]["ladder"]["section"] == 0
    assert [(t["id"], t["got"]) for t in step["interview"]["key_terms"]] == [("token-bucket", True), ("http-429", True)]
    # Nothing was written by the API while the section waited on its checks.
    assert marker.requests == []


def until_design(db, s) -> list[str]:
    """Answer everything before the next design question (lessons read, checks answered): the terms checked."""
    terms = []
    for _ in range(12):
        step = study.current(db, s)
        if step["type"] == "lesson":
            study.advance(db, s)
            continue
        if s.state["current"].get("round") == "design":
            return terms
        if step["interview"].get("key_term"):
            terms.append(step["interview"]["key_term"]["id"])
        answer(db, s)
    raise AssertionError("no design question came")


def test_a_missed_term_is_checked_again_before_the_section(db, gamma, marker):  # noqa: F811
    teach_everything(db)
    marker.met = lambda point: "no" if "Bursts" in point else "yes"
    s = interview.start_drill(db, gamma)
    study.current(db, s)
    r = answer(db, s)  # the first token-bucket check: missed
    assert r["score"] < mastery.CORRECT_SCORE
    assert by_key(db, "g-d1-0").id not in {st.get("item_id") for st in queued(s)}  # the section waits
    # The other token-bucket question comes before it (and it's got this time).
    assert sorted(until_design(db, s)) == ["http-429", "token-bucket"]
    assert current_item(db, s).data["import_key"] == "g-d1-0"


def test_with_no_check_left_the_section_goes_ahead_with_its_cards(db, gamma, marker):  # noqa: F811
    teach_everything(db)
    marker.met = lambda point: "no"
    s = interview.start_drill(db, gamma)
    assert sorted(until_design(db, s)) == ["http-429", "token-bucket", "token-bucket"]
    assert current_item(db, s).data["import_key"] == "g-d1-0"
    step = study.current(db, s)
    assert [t["got"] for t in step["interview"]["key_terms"]] == [False, False]


def test_the_top_rung_never_stops_for_key_terms(db, gamma, marker):  # noqa: F811
    teach_everything(db, design=4)
    s = interview.start_drill(db, gamma)
    assert first_interview(s).get("term") is None and first_interview(s)["rung"] == 4


def test_a_question_without_key_terms_is_asked_straight_away(db, graph, content, marker):  # noqa: F811
    teach_everything(db)
    app = interview.practice_app(db)
    assert key_terms.gate(db, app.id, [], set(), set()).ask == []


def test_the_shipped_rate_limiter_question_checks_its_key_terms_first(db, graph, tmp_path, marker):  # noqa: F811
    import shutil

    from test_interview_ramp import CODING, SHIPPED, make_app

    from swe_tutor.engine import method_import

    folder = tmp_path / "interview"
    shutil.copytree(SHIPPED / "lessons", folder / "lessons")
    (folder / "practice").mkdir()
    for name in ("design-sections.yaml", "design-sets.yaml", "key-terms.yaml"):
        shutil.copy(SHIPPED / "practice" / name, folder / "practice")
    (folder / "practice" / "coding.yaml").write_text(CODING)
    report = method_import.import_method(db, graph, folder)
    assert report.errors == [] and report.warnings == []
    limiter = by_key(db, "pr-s0-ratelimiter")
    assert limiter.data["interview"]["needs"] == ["rate-limit-algorithms", "http-429", "fail-open-closed"]
    practice = interview.practice_app(db)
    gate = key_terms.gate(db, practice.id, [limiter], set(), set())
    assert [key_terms.term_of(i)["id"] for i in gate.ask] == ["rate-limit-algorithms", "http-429", "fail-open-closed"]
    # In a drill the checks are marked for the drill's application, as practice questions are.
    app = make_app(db, graph, [{"type": "design", "minutes": 45}])
    teach_everything(db)
    s = interview.start_drill(db, app)
    first = first_interview(s)
    assert first.get("term") == "nfr" and first["for_app"] == app.id
