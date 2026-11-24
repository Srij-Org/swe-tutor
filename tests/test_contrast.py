"""The `contrast` kind: a few short situations, each to be matched to one of two or three easily
confused ideas, and its place in reviews (curriculum/contrasts.yaml)."""

from datetime import timedelta

from swe_tutor.db.models import Attempt, StudySession
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate, grade
from swe_tutor.llm.schemas import ContrastCase, GeneratedItem


def _g(**over):
    base = dict(
        kind="contrast",
        difficulty=2,
        prompt="For each situation, which protocol fits?",
        choices=["TCP", "UDP"],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code="",
        tests="",
        reference_answer="",
        rubric=[],
        explanation="Ordered and reliable versus fast and lossy.",
        concepts=[],
        contrast_cases=[
            ContrastCase(
                text="A bank transfer must arrive complete and in order.",
                answer_index=0,
                why="Loss or reordering would corrupt it.",
            ),
            ContrastCase(
                text="A live video call where a late frame is useless.",
                answer_index=1,
                why="Retransmitting a stale frame only adds delay.",
            ),
            ContrastCase(
                text="Downloading a large file over a flaky link.", answer_index=0, why="Every byte must arrive."
            ),
        ],
    )
    return GeneratedItem(**{**base, **over})


def test_a_well_formed_contrast_is_kept():
    assert generate.validate_item(_g(), offline=True) is not None


def test_a_contrast_needs_every_label_used_and_no_label_in_a_situation():
    one_sided = _g(contrast_cases=[c for c in _g().contrast_cases if c.answer_index == 0])
    assert generate.validate_item(one_sided, offline=True) is None
    gives_away = _g(
        contrast_cases=[*_g().contrast_cases[:2], ContrastCase(text="It uses UDP datagrams.", answer_index=1, why="")]
    )
    assert generate.validate_item(gives_away, offline=True) is None
    assert generate.validate_item(_g(choices=["TCP"]), offline=True) is None
    assert generate.validate_item(_g(contrast_cases=_g().contrast_cases[:2]), offline=True) is None  # 3-5 situations


def _item(db):
    row = generate._to_row("net-tcp-udp", 1, _g(), "t")
    db.add(row)
    db.flush()
    return row


def test_it_is_marked_by_the_share_of_situations_matched(db):
    item = _item(db)
    assert item.data["contrast_cases"][0]["answer_index"] == 0
    right = grade.grade(item, {"answers": [0, 1, 0]})
    assert right.score == 1.0 and right.feedback["correct_cases"] == [0, 1, 0]
    two_of_three = grade.grade(item, {"answers": [0, 0, 0]})
    assert round(two_of_three.score, 3) == 0.667 and two_of_three.feedback["verdict"] == "partially_correct"
    assert grade.grade(item, {"answers": [1, 0]}).score == 0.0  # unanswered situations are misses
    assert "contrast" in grade.AUTO_KINDS


def test_the_learner_sees_the_situations_and_labels_but_not_the_answers(db):
    p = sess.item_payload(_item(db))
    assert p["choices"] == ["TCP", "UDP"]
    assert p["cases"] == [c.text for c in _g().contrast_cases]
    assert "contrast_cases" not in p and "correct_cases" in sess.REVEAL_KEYS


def test_the_writer_is_told_which_ideas_to_contrast(db, graph):
    from swe_tutor.engine import mastery

    request = generate.item_request(db, graph, mastery.topic_edges(db), "net-tcp-udp", 1, ["contrast"], 2)
    assert "TCP" in request and "UDP" in request and "contrast" in request


# ---------------------------------------------------------------- in reviews


def _due(db, topic, level=1):
    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, topic, level, now - timedelta(days=10))
    unit.due = now - timedelta(hours=1)
    return unit


def test_due_reviews_in_a_pair_become_one_contrast(db, graph):
    _due(db, "db-sql-basics", 2)
    _due(db, "db-nosql", 1)
    steps = [st for st in sess.plan_daily(db, graph, consume_recall=False) if st["type"] == "review"]
    contrast = [st for st in steps if st.get("contrast") == "sql-nosql"]
    assert len(contrast) == 1
    assert contrast[0]["topic_id"] == "db-nosql" and contrast[0]["kinds"] == ["contrast"] and contrast[0]["level"] == 1
    assert sorted(map(tuple, contrast[0]["units"])) == [("db-nosql", 1), ("db-sql-basics", 2)]
    assert not any(st["topic_id"] in ("db-sql-basics", "db-nosql") and "contrast" not in st for st in steps)


def test_not_again_within_a_fortnight_and_not_before_every_topic_is_learned(db, graph):
    _due(db, "db-sql-basics", 1)  # db-nosql not learned yet: no contrast
    assert not any(st.get("contrast") for st in sess.plan_daily(db, graph, consume_recall=False))
    _due(db, "db-nosql", 1)
    set_setting(db, "contrast_log", {"sql-nosql": scheduler.now_utc().isoformat()})
    assert not any(st.get("contrast") for st in sess.plan_daily(db, graph, consume_recall=False))


def test_one_answer_rates_every_topic_in_the_pair(db, graph):
    units = [_due(db, "db-sql-basics", 2), _due(db, "db-nosql", 1)]
    item = generate._to_row(
        "db-nosql",
        1,
        _g(
            choices=["Relational (SQL)", "Document or key-value (NoSQL)"],
            contrast_cases=[
                ContrastCase(text="Orders with line items and stock, updated together.", answer_index=0, why=""),
                ContrastCase(text="One user's profile blob read by id at huge scale.", answer_index=1, why=""),
                ContrastCase(text="Reports joining customers to invoices.", answer_index=0, why=""),
            ],
        ),
        "t",
    )
    db.add(item)
    s = StudySession(kind="daily", state={"queue": [], "requeued": []})
    db.add(s)
    db.flush()
    attempt = Attempt(
        item_id=item.id,
        session_id=s.id,
        context="review",
        response={"answers": [0, 1, 0]},
        score=1.0,
        confidence=3,
        feedback={},
    )
    db.add(attempt)
    db.flush()
    reps = [u.reps for u in units]
    step = {
        "type": "review",
        "topic_id": "db-nosql",
        "level": 1,
        "kinds": ["contrast"],
        "contrast": "sql-nosql",
        "units": [["db-sql-basics", 2], ["db-nosql", 1]],
    }
    sess.apply_learning(db, s, graph, step, item, attempt)
    assert [u.reps for u in units] == [r + 1 for r in reps]
    assert all(scheduler._as_utc(u.due) > scheduler.now_utc() for u in units)
    assert "sql-nosql" in get_setting(db, "contrast_log")


def test_the_vault_shows_the_situations_and_the_answers(db):
    from swe_tutor.vault import notes

    item = _item(db)
    question = notes._question_parts(item)
    assert "TCP · UDP" in question and "1. A bank transfer" in question
    assert "2. **UDP**" in notes._right_answer_parts(item)
    from swe_tutor.llm import open_book

    assert not open_book.eligible(item)
