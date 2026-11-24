"""The SQL lab's runner: your query on a throwaway in-memory database, read-only and bounded, and
how its result is compared with the reference query's."""

import pytest

from swe_tutor.runner import sql_runner as sql

SETUP = """
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, city TEXT);
CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL);
INSERT INTO customers VALUES (1, 'Ada', 'London'), (2, 'Grace', 'New York'), (3, 'Linus', NULL);
INSERT INTO orders VALUES (1, 1, 10.5), (2, 1, 4.5), (3, 2, 20.0);
"""


def test_a_query_returns_its_columns_and_rows():
    run = sql.run_query(SETUP, "SELECT name, city FROM customers ORDER BY id")
    assert run.error == ""
    assert run.columns == ["name", "city"]
    assert run.rows == [["Ada", "London"], ["Grace", "New York"], ["Linus", None]]


def test_the_database_is_read_only_to_your_query():
    run = sql.run_query(SETUP, "DELETE FROM customers")
    assert run.error and run.rows == []
    assert sql.run_query(SETUP, "SELECT count(*) FROM customers").rows == [[3]]  # each run starts fresh


@pytest.mark.parametrize(
    "query",
    [
        "ATTACH DATABASE 'x.db' AS x",
        "PRAGMA table_info(customers)",
        "SELECT load_extension('x')",
        "SELECT random()",
        "VACUUM INTO 'copy.db'",
    ],
)
def test_it_refuses_what_could_reach_outside_or_vary(query):
    run = sql.run_query(SETUP, query)
    assert run.error, query


def test_one_statement_at_a_time():
    assert sql.run_query(SETUP, "SELECT 1; SELECT 2").error


def test_runaway_work_and_huge_results_are_cut_off():
    forever = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n"
    assert "too much work" in sql.run_query(SETUP, forever).error
    many = sql.run_query(
        SETUP, "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) SELECT i FROM n"
    )
    assert many.truncated and len(many.rows) == sql.MAX_ROWS


def test_a_broken_setup_says_so():
    assert sql.run_query("CREATE TABLE (", "SELECT 1").setup_error


def test_order_counts_only_when_the_query_sorts_at_the_top_level():
    assert sql.sorts("SELECT name FROM customers ORDER BY name")
    assert not sql.sorts("SELECT name, rank() OVER (ORDER BY total) FROM orders")
    assert not sql.sorts("SELECT * FROM (SELECT * FROM orders ORDER BY total) t")
    assert not sql.sorts("SELECT 'order by' AS x -- order by\nFROM orders")


def test_results_match_by_value_ignoring_names_and_number_types():
    exp = {"columns": ["n"], "rows": [[1], [2.0], [None]]}
    assert sql.compare(exp, sql.SqlRun(["x"], [[2], [None], [1.0]]), ordered=False).same
    assert not sql.compare(exp, sql.SqlRun(["x"], [[2], [None], [1]]), ordered=True).same
    assert "order" in sql.compare(exp, sql.SqlRun(["x"], [[2], [None], [1]]), ordered=True).note
    missing = sql.compare(exp, sql.SqlRun(["x"], [[1], [2]]), ordered=False)
    assert not missing.same and missing.note == "1 expected row missing."
    assert "column" in sql.compare(exp, sql.SqlRun(["x", "y"], [[1, 1]]), ordered=False).note


def test_a_reference_query_must_give_one_answer():
    assert sql.reference_problem("SELECT name FROM customers LIMIT 2")
    assert sql.reference_problem("SELECT date('now')")
    assert sql.reference_problem("SELECT abs(random())")
    assert sql.reference_problem("SELECT name FROM customers ORDER BY id LIMIT 2") is None
