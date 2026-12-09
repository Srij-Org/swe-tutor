from datetime import UTC, datetime, timedelta

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import LeetCodeProblem
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import leetcode, mastery
from swe_tutor.engine import session as sess

TOPIC = "dsa-arrays-hashing"


def _load(db):
    leetcode.load_problems(db, PROJECT_ROOT / "curriculum")


def _master(db, topic_id, *levels):
    for level in levels:
        db.add(mastery.Mastery(topic_id=topic_id, level=level, alpha=9.0, beta=1.0, direct_attempts=4, streak=3))
    db.flush()


def _shaky(db, topic_id, level):
    db.add(mastery.Mastery(topic_id=topic_id, level=level, alpha=4.0, beta=2.0, direct_attempts=4))
    db.flush()


def _unlocked(db, topic_id):
    _, reach = mastery.topic_edges_and_reach(db)
    ps = db.query(LeetCodeProblem).filter(LeetCodeProblem.topic_id == topic_id).all()
    return {p.difficulty for p in ps if leetcode.is_unlocked(p, reach)}


def test_problems_open_by_difficulty(db):
    _load(db)
    assert _unlocked(db, TOPIC) == set()
    _master(db, TOPIC, 1)
    assert _unlocked(db, TOPIC) == {"Easy"}
    _master(db, "dsa-sliding-window", 1, 2)
    assert _unlocked(db, "dsa-sliding-window") == {"Easy", "Medium"}
    _master(db, "dsa-two-pointers", 1, 2, 3)
    assert _unlocked(db, "dsa-two-pointers") == {"Easy", "Medium", "Hard"}


def test_a_shaky_middle_level_does_not_hide_a_mastered_one_above_it(db):
    _load(db)
    _master(db, TOPIC, 1, 3)
    _shaky(db, TOPIC, 2)
    edges, reach = mastery.topic_edges_and_reach(db)
    assert edges[TOPIC] == 1 and reach[TOPIC] == 3
    assert _unlocked(db, TOPIC) == {"Easy", "Medium"}  # Arrays & hashing has no Hard problem


def test_nothing_opens_without_level_one(db):
    _load(db)
    _master(db, TOPIC, 2, 3)
    assert _unlocked(db, TOPIC) == set()


def test_step_prefers_a_due_resolve(db, graph):
    _load(db)
    _master(db, TOPIC, 1)
    _master(db, "dsa-stack", 1)
    old = db.get(LeetCodeProblem, "valid-parentheses")
    old.status, old.due = "solved", datetime.now(UTC) - timedelta(days=1)
    db.flush()
    step = sess.leetcode_step(db, graph, [TOPIC])
    assert step == {
        "type": "leetcode",
        "topic_id": "dsa-stack",
        "level": 3,
        "slug": "valid-parentheses",
        "resolve": True,
    }


def test_step_picks_a_problem_on_a_topic_in_the_session(db, graph):
    _load(db)
    _master(db, TOPIC, 1)
    _master(db, "dsa-stack", 1)
    step = sess.leetcode_step(db, graph, ["py-loops", "dsa-stack"])
    assert step["topic_id"] == "dsa-stack" and step["slug"] == "valid-parentheses" and not step["resolve"]
    # Nothing open on the session's topics: the easiest open problem anywhere.
    step = sess.leetcode_step(db, graph, ["py-loops"])
    assert step["topic_id"] == TOPIC and step["slug"] == "contains-duplicate"


def test_step_waits_after_one_was_solved_or_skipped(db, graph):
    _load(db)
    _master(db, TOPIC, 1)
    set_setting(db, "leetcode_step_at", (datetime.now(UTC) - timedelta(hours=10)).isoformat())
    assert sess.leetcode_step(db, graph, [TOPIC]) is None
    set_setting(db, "leetcode_step_at", (datetime.now(UTC) - timedelta(hours=40)).isoformat())
    assert sess.leetcode_step(db, graph, [TOPIC]) is not None


def test_no_step_when_nothing_is_open_or_on_the_phone(db, graph, monkeypatch):
    _load(db)
    assert sess.leetcode_step(db, graph, [TOPIC]) is None
    _master(db, TOPIC, 1)
    monkeypatch.setattr(sess, "cloud", lambda: True)
    assert sess.leetcode_step(db, graph, [TOPIC]) is None


def test_daily_plan_has_a_problem_only_in_long_enough_sessions(db, graph, fake_llm):
    _load(db)
    _master(db, TOPIC, 1)
    full = sess.plan_daily(db, graph, consume_recall=False)
    assert [st["slug"] for st in full if st["type"] == "leetcode"] == ["contains-duplicate"]
    # That day it stands in for the coding block's longer stages.
    assert all(st.get("stage") == "predict" for st in full if st["type"] == "coding")
    long = sess.plan_daily(db, graph, consume_recall=False, minutes=sess.LEETCODE_MIN_MINUTES)
    assert any(st["type"] == "leetcode" for st in long)
    short = sess.plan_daily(db, graph, consume_recall=False, minutes=30)
    assert not any(st["type"] == "leetcode" for st in short)
    keep_going = sess.plan_daily(db, graph, consume_recall=False, coding=False)
    assert not any(st["type"] == "leetcode" for st in keep_going)


def _session_on_problem(db, graph):
    s = sess.start_daily(db)
    s.state = {**s.state, "queue": [sess.leetcode_step(db, graph, [TOPIC])], "current": None}
    db.flush()
    return s


def test_solving_it_in_a_session_reviews_and_moves_on(db, graph, fake_llm):
    _load(db)
    _master(db, TOPIC, 1)
    s = _session_on_problem(db, graph)
    shown = sess.current(db, s)
    assert shown["type"] == "leetcode" and shown["problem"]["slug"] == "contains-duplicate"
    assert shown["problem"]["unlocked"]
    after = sess.submit_leetcode(db, s, "def f(nums): return len(set(nums)) < len(nums)", 12, False)
    assert after["type"] == "leetcode" and after["step"]["review"]["score"] == 0.9
    p = db.get(LeetCodeProblem, "contains-duplicate")
    assert p.status == "solved" and p.due is not None
    assert db.get(mastery.Mastery, (TOPIC, 3)).direct_attempts >= 1  # applying the pattern is L3 evidence
    assert get_setting(db, "leetcode_step_at")
    assert sess.advance(db, s)["type"] == "complete"
    assert s.state["history"][-1]["slug"] == "contains-duplicate"


def test_not_today_skips_it_and_waits(db, graph, fake_llm):
    _load(db)
    _master(db, TOPIC, 1)
    s = _session_on_problem(db, graph)
    sess.current(db, s)
    sess.skip(db, s)
    assert db.get(LeetCodeProblem, "contains-duplicate").status == "todo"
    assert sess.leetcode_step(db, graph, [TOPIC]) is None


def test_every_submission_is_kept_with_its_review(db, fake_llm):
    _load(db)
    leetcode.submit_solution(db, "contains-duplicate", "def first(): pass", 20, True)
    leetcode.submit_solution(db, "contains-duplicate", "def second(): pass", None, False)
    kept = leetcode.submissions(db, "contains-duplicate")
    assert [s["code"] for s in kept] == ["def second(): pass", "def first(): pass"]  # newest first
    assert kept[1]["minutes"] == 20 and kept[1]["used_help"] and kept[1]["review"]["feedback"] == "good"
    assert kept[0]["review"]["score"] == 0.9 and kept[0]["submitted_at"]
    assert leetcode.submissions(db, "two-sum") == []


def _locks(db, graph):
    edges, reach = mastery.topic_edges_and_reach(db)
    return leetcode.unlock_paths(graph, edges, reach, db.query(LeetCodeProblem).all())


def test_a_locked_set_lists_what_opens_it_most_fundamental_first(db, graph):
    _load(db)
    locks = _locks(db, graph)
    assert "Arrays & Hashing" in locks  # nothing learned yet: every set is locked
    two = locks["Two Pointers"]
    ids = [s["id"] for s in two["steps"]]
    # The set's own topic, to recall (L1), comes last, after everything it builds on.
    assert ids[-1] == "dsa-two-pointers" and two["steps"][-1]["needed"] == 1
    assert {"dsa-arrays-hashing", "dsa-sorting"} <= set(ids)
    assert ids.index("dsa-sorting") > ids.index("dsa-complexity")
    assert next(s for s in two["steps"] if s["id"] == "dsa-sorting")["needed"] == 2  # dsa-sorting@2
    assert two["done"] == 0 and two["total"] == len(ids)


def test_learning_the_way_there_counts_and_opening_it_drops_the_set(db, graph):
    _load(db)
    before = _locks(db, graph)["Stack"]
    for step in before["steps"][:-1]:  # everything Stacks builds on, to the depth it needs
        _master(db, step["id"], *range(1, step["needed"] + 1))
    after = _locks(db, graph)["Stack"]
    assert [s["id"] for s in after["steps"]] == ["dsa-stack"]
    assert after["steps"][0]["ready"] and after["done"] == after["total"] - 1 == len(before["steps"]) - 1
    _master(db, "dsa-stack", 1)
    assert "Stack" not in _locks(db, graph)  # Easy problems open: the set is no longer locked
