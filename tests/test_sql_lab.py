"""The SQL lab: `sql` questions (one query on a throwaway database, marked on its result), which
topics ask them (`lab: sql`), and lab sessions (Practice -> Labs)."""

import json

import pytest

from swe_tutor.curriculum.loader import LABS
from swe_tutor.db.models import Attempt
from swe_tutor.engine import mastery
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate, grade
from swe_tutor.llm.schemas import GeneratedItem

SETUP = """
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, city TEXT);
CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL);
INSERT INTO customers VALUES (1, 'Ada', 'London'), (2, 'Grace', 'New York'), (3, 'Linus', NULL);
INSERT INTO orders VALUES (1, 1, 10.5), (2, 1, 4.5), (3, 2, 20.0);
"""
REFERENCE = "SELECT c.name, SUM(o.total) FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.name"


def _g(**over):
    base = dict(
        kind="sql",
        difficulty=2,
        prompt="Each customer's name and the total of their orders.",
        choices=[],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code=SETUP,
        tests="",
        reference_answer=REFERENCE,
        rubric=[],
        explanation="Join, then group.",
        concepts=[],
    )
    return GeneratedItem(**{**base, **over})


def _item(db, **over):
    g = generate.validate_item(_g(**over))
    assert g is not None
    row = generate._to_row("db-sql-joins", 2, g, "t")
    db.add(row)
    db.flush()
    return row


def test_writing_works_out_the_expected_result_from_the_reference():
    g = generate.validate_item(_g())
    expected = json.loads(g.expected_output)
    assert sorted(expected["rows"]) == [["Ada", 15.0], ["Grace", 20.0]]
    assert expected["ordered"] is False
    assert json.loads(generate.validate_item(_g(reference_answer=REFERENCE + " ORDER BY 2 DESC")).expected_output)[
        "ordered"
    ]


@pytest.mark.parametrize(
    "reference",
    [
        "SELECT name FROM customers LIMIT 2",  # which two isn't defined
        "SELECT name FROM nowhere",  # fails
        "SELECT name FROM customers WHERE 1 = 0",  # nothing to compare
        "SELECT abs(random()) % 2",  # differs each run
    ],
)
def test_a_question_without_one_clear_answer_is_dropped(reference):
    assert generate.validate_item(_g(reference_answer=reference)) is None


def test_a_query_is_marked_on_its_result_not_its_wording(db):
    item = _item(db)
    other_wording = (
        "SELECT name, (SELECT SUM(total) FROM orders WHERE customer_id = customers.id) AS spent "
        "FROM customers WHERE id IN (SELECT customer_id FROM orders)"
    )
    right = grade.grade(item, {"text": other_wording})
    assert right.score == 1.0 and right.feedback["verdict"] == "correct"
    wrong = grade.grade(item, {"text": "SELECT name, 0 FROM customers"})
    assert wrong.score == 0.0 and "missing" in wrong.feedback["sql"]["note"]
    assert wrong.feedback["sql"]["rows"] == [["Ada", 0], ["Grace", 0], ["Linus", 0]]
    broken = grade.grade(item, {"text": "SELEC name"})
    assert broken.score == 0.0 and broken.feedback["sql"]["error"]
    assert "sql" in grade.AUTO_KINDS


def test_order_is_marked_only_when_the_question_sorts(db):
    item = _item(db, reference_answer=REFERENCE + " ORDER BY 2 DESC")
    assert (
        grade.grade(item, {"text": REFERENCE + " ORDER BY 2"}).feedback["sql"]["note"]
        == "The right rows, in the wrong order."
    )


def test_the_learner_sees_the_tables_but_not_the_answer(db):
    p = sess.item_payload(_item(db))
    assert p["starter_code"] == SETUP
    assert "reference_answer" not in p and "expected_output" not in p


def test_sql_topics_ask_queries_but_reviews_and_diagnostics_stay_quick(graph):
    assert graph.topics["db-sql-joins"].lab == "sql" and graph.topics["db-sql-basics"].lab == "sql"
    assert "sql" in LABS
    assert generate.kinds_for("databases", 2, lab="sql")[0] == "sql"
    assert "sql" not in generate.kinds_for("databases", 2, lab="sql", diagnostic=True)
    assert "sql" not in generate.kinds_for_step("databases", "review", 2, lab="sql")
    assert "sql" not in generate.kinds_for_step("databases", "try_first", 2, lab="sql")
    assert "sql" not in generate.kinds_for("databases", 2)  # other topics: unchanged


def test_try_it_runs_a_query_without_submitting(db):
    from swe_tutor.api.learn import SqlBody, run_sql

    item = _item(db)
    r = run_sql(SqlBody(item_id=item.id, query="SELECT name FROM customers ORDER BY id"), db)
    assert r["columns"] == ["name"] and r["rows"] == [["Ada"], ["Grace"], ["Linus"]] and r["error"] == ""
    assert db.query(Attempt).filter_by(item_id=item.id).count() == 0


def test_a_lab_session_practises_learned_sql_topics_with_queries(db, graph):
    _learn(db, "db-sql-basics", 2)
    s = sess.start_lab(db, "sql")
    steps = s.state["queue"]
    practice = [st for st in steps if st.get("lab") == "sql"]
    assert practice and all(st["kinds"] == ["sql"] and st["topic_id"] == "db-sql-basics" for st in practice)
    assert {st["level"] for st in practice} <= {1, 2}


def test_a_lab_serves_its_questions_on_levels_you_have_already_learned(db):
    """Practice on a learned level is normally dropped as settled; a lab's is the point."""
    _learn(db, "db-sql-basics", 2)
    for _ in range(2):
        row = generate._to_row("db-sql-basics", 2, generate.validate_item(_g()), "t")
        db.add(row)
    db.flush()
    s = sess.start_lab(db, "sql")
    served = sess.current(db, s)
    assert served["type"] == "item" and served["item"]["kind"] == "sql" and served["step"]["lab"] == "sql"


def test_a_lab_with_nothing_unlocked_says_what_to_learn_first(db):
    with pytest.raises(ValueError, match="Relational model and SQL basics"):
        sess.start_lab(db, "sql")


def _learn(db, topic_id, level):
    mastery.infer_known(db, topic_id, level)
    db.flush()
