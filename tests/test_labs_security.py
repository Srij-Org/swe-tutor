"""Phase 4c: the security lab. Fix and debug questions whose exploit tests (test_exploit_...) show an
attack working on the starting code; a fix must stop it while the functional tests keep passing.
Tests run with the network off."""

from swe_tutor.curriculum.loader import LABS
from swe_tutor.engine import mastery
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate, grade
from swe_tutor.llm.schemas import GeneratedItem, ItemBatch, ProjectFile
from swe_tutor.runner import code_runner

SECURITY_LABS = {
    "sec-web-vulns",
    "sec-injection",
    "sec-file-paths",
    "sec-ssrf",
    "sec-access-control",
    "sec-auth-attacks",
    "sec-llm-security",
}


def test_the_security_track_has_its_attack_topics_in_the_lab(graph):
    topics = {t.id for t in graph.topics.values() if t.track_id == "security"}
    assert len(topics) == 11 and SECURITY_LABS <= topics
    assert LABS["security"] and {t.id for t in sess.lab_topics(graph, "security")} == SECURITY_LABS


def test_tests_run_with_the_network_off_but_local_work_still_runs():
    tests = """import socket, pytest

def test_outside_is_refused():
    with pytest.raises(OSError):
        socket.create_connection(("93.184.216.34", 80), timeout=2)
    with pytest.raises(OSError):
        socket.gethostbyname("example.com")

def test_local_work_runs(tmp_path):
    (tmp_path / "a.txt").write_text("hi")
    assert socket.gethostbyname("localhost").startswith("127.")
"""
    result = code_runner.run_tests("", tests)
    assert result.passed == result.total == 2, result.output


# ---------------------------------------------------------------- a fix: SQL injection

STARTER = """def find_user(db, name):
    return db.execute(f"SELECT id, name FROM users WHERE name = '{name}'").fetchall()
"""
FIXED = """def find_user(db, name):
    return db.execute("SELECT id, name FROM users WHERE name = ?", (name,)).fetchall()
"""
FUNCTIONAL = """import sqlite3
from solution import find_user


def _db():
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE users (id INTEGER, name TEXT)")
    db.executemany("INSERT INTO users VALUES (?, ?)", [(1, "ana"), (2, "bo")])
    return db


def test_finds_a_user():
    assert find_user(_db(), "ana") == [(1, "ana")]


def test_finds_another():
    assert find_user(_db(), "bo") == [(2, "bo")]


def test_unknown_name():
    assert find_user(_db(), "zed") == []
"""
TESTS = (
    FUNCTIONAL
    + """

def test_exploit_or_true_returns_nobody():
    assert find_user(_db(), "x' OR '1'='1") == []
"""
)


def _fix(**over):
    base = dict(
        kind="fix",
        difficulty=2,
        prompt="find_user can be made to return every account. Make it safe.",
        choices=[],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code=STARTER,
        tests=TESTS,
        reference_answer=FIXED,
        rubric=[],
        explanation="Pass the name as a parameter, never in the SQL.",
        concepts=[],
    )
    return GeneratedItem(**{**base, **over})


def test_a_security_fix_must_show_the_attack_working_then_stopped():
    assert generate.validate_item(_fix(), exploit=True) is not None
    no_attack = _fix(tests=FUNCTIONAL + "\n\ndef test_quotes():\n    assert find_user(_db(), \"x' OR '1'='1\") == []\n")
    assert generate.validate_item(no_attack) is not None  # an ordinary fix...
    assert generate.validate_item(no_attack, exploit=True) is None  # ...isn't an attack to stop
    already_safe = _fix(starter_code=FIXED + "\n# safe already\n")
    assert generate.validate_item(already_safe, exploit=True) is None
    broken = STARTER.replace("WHERE name", "WHERE id = 99 AND name")
    assert generate.validate_item(_fix(starter_code=broken), exploit=True) is None  # functional tests fail too


def test_storing_a_security_topic_s_questions_checks_their_attack(db):
    plain = _fix(tests=FUNCTIONAL + "\n\ndef test_quotes():\n    assert find_user(_db(), \"x' OR '1'='1\") == []\n")
    stored = generate.store_items(db, "sec-injection", 2, ["fix"], ItemBatch(items=[plain, _fix()]), "t")
    assert [row.data["tests"] for row in stored] == [TESTS]


def _stored(db):
    row = generate._to_row("sec-injection", 2, generate.validate_item(_fix(), exploit=True), "t")
    db.add(row)
    db.flush()
    return row


def test_a_fix_the_attack_still_gets_through_is_never_even_partly_right(db):
    item = _stored(db)
    safe = grade.grade(item, {"code": FIXED})
    assert safe.score == 1.0 and safe.feedback["exploit"] == "blocked"
    unchanged = grade.grade(item, {"code": STARTER})  # 3 of 4 tests pass, but the attack works
    assert unchanged.feedback["exploit"] == "open" and unchanged.score < mastery.PARTLY_SCORE
    blunt = grade.grade(item, {"code": "def find_user(db, name):\n    return []\n"})
    assert blunt.feedback["exploit"] == "blocked" and blunt.score < mastery.CORRECT_SCORE  # broke what it's for


def test_the_learner_is_told_it_is_an_attack_but_never_sees_its_tests(db):
    p = sess.item_payload(_stored(db))
    assert p["security"] is True and p["starter_code"] == STARTER
    assert "tests" not in p and "reference_answer" not in p


# ---------------------------------------------------------------- a debug package: path traversal

STORE = """import os


def read(base, name):
    return open(os.path.join(base, name)).read()
"""
STORE_FIXED = """import os


def read(base, name):
    root = os.path.realpath(base)
    path = os.path.realpath(os.path.join(root, name))
    if os.path.commonpath([root, path]) != root:
        raise ValueError("outside the folder")
    return open(path).read()
"""
API = """from docs.store import read


def download(base, name):
    return {"body": read(base, name)}
"""
PACKAGE_TESTS = """import pytest
from docs.api import download


@pytest.fixture
def base(tmp_path):
    (tmp_path / "public").mkdir()
    (tmp_path / "public" / "a.txt").write_text("hello")
    (tmp_path / "secret.txt").write_text("key")
    return str(tmp_path / "public")


def test_downloads_a_file(base):
    assert download(base, "a.txt") == {"body": "hello"}


def test_exploit_dot_dot_stays_inside(base):
    with pytest.raises(ValueError):
        download(base, "../secret.txt")
"""


def _package(**over):
    base = dict(
        kind="debug",
        difficulty=3,
        prompt="A tester downloaded a file from outside the public folder.",
        choices=[],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code="",
        tests=PACKAGE_TESTS,
        reference_answer="read joins the name without checking where it lands.",
        rubric=["read in docs/store.py joins the name unchecked, so ../ leaves the folder"],
        explanation="Resolve the path, then check it is still inside the folder.",
        concepts=[],
        files=[
            ProjectFile(path="docs/__init__.py", content=""),
            ProjectFile(path="docs/store.py", content=STORE),
            ProjectFile(path="docs/api.py", content=API),
        ],
        reference_files=[ProjectFile(path="docs/store.py", content=STORE_FIXED)],
    )
    return GeneratedItem(**{**base, **over})


def test_a_security_package_shows_the_attack_and_is_marked_as_one(db, monkeypatch):
    g = generate.validate_item(_package(), exploit=True)
    assert g is not None and "test_exploit_dot_dot_stays_inside" in g.expected_output
    row = generate._to_row("sec-file-paths", 3, g, "t")
    db.add(row)
    db.flush()
    assert sess.item_payload(row)["security"] is True
    seen = {}

    def fake(item, response, deep, context=""):
        seen["context"] = context
        return grade.Outcome(1.0, "claude", {"points": []})

    monkeypatch.setattr(grade, "grade_with_claude", fake)
    out = grade.grade(row, {"files": {"docs/store.py": STORE_FIXED}, "root_cause": "unchecked join"})
    assert out.score == 1.0 and out.feedback["exploit"] == "blocked" and "attack" in seen["context"]
    assert grade.grade(row, {"files": {}, "root_cause": "x"}).feedback["exploit"] == "open"


# ---------------------------------------------------------------- kinds, rules and lab sessions


def test_security_topics_ask_attacks_to_stop_from_level_2(db, graph):
    assert generate.kinds_for("security", 1, lab="security")[0] == "mcq"
    assert generate.kinds_for("security", 2, lab="security")[0] == "fix"
    assert "debug" in generate.kinds_for("security", 3, lab="security")
    assert "fix" not in generate.kinds_for_step("security", "review", 2, lab="security")
    request = generate.item_request(db, graph, {}, "sec-injection", 2, ["fix", "short"], 2)
    assert "test_exploit_" in request and "network" in request
    assert "test_exploit_" not in generate.item_request(db, graph, {}, "sec-fundamentals", 2, ["short"], 2)


def test_a_security_lab_session_makes_one_file_safe_at_l2_and_a_package_at_l3(db, graph):
    mastery.infer_known(db, "sec-injection", 3)
    db.flush()
    steps = [st for st in sess.plan_lab(db, graph, "security") if st.get("topic_id") == "sec-injection"]
    assert {(st["level"], tuple(st["kinds"])) for st in steps} == {(3, ("debug", "fix")), (2, ("fix",))}
