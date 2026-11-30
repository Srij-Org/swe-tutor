"""A tiny real git repo and the files a Claude Code run would write about it (docs/CODEBASES.md),
for the codebase tests. Everything lives in the test's temp folder."""

import subprocess
from pathlib import Path
from typing import Any

import yaml

API = '''from app.orders import place_order


def handle_post_order(request):
    """POST /orders: validate, then place the order."""
    body = request.json()
    if "sku" not in body:
        return {"status": 400}
    order = place_order(body["sku"], body.get("qty", 1))
    return {"status": 201, "id": order.id}
'''

ORDERS = '''from dataclasses import dataclass

from app.db import save


@dataclass
class Order:
    id: int
    sku: str
    qty: int


def place_order(sku, qty):
    order = Order(id=0, sku=sku, qty=qty)
    order.id = save(order)
    return order
'''

ORDERS_V2 = ORDERS.replace("    order = Order(id=0, sku=sku, qty=qty)\n",
                           "    if qty < 1:\n        raise ValueError(\"qty\")\n    order = Order(id=0, sku=sku, qty=qty)\n")

DB = '''import sqlite3

_conn = sqlite3.connect(":memory:")


def save(order):
    cur = _conn.execute("INSERT INTO orders (sku, qty) VALUES (?, ?)", (order.sku, order.qty))
    return cur.lastrowid
'''

README = "# Tinyshop\n\nAn order API.\n\nWe use SQLite because one process serves everything.\n"


def git(path: Path, *args: str) -> str:
    out = subprocess.run(["git", "-C", str(path), "-c", "user.name=t", "-c", "user.email=t@example.com",
                          "-c", "commit.gpgsign=false", *args], capture_output=True, text=True, check=True)
    return out.stdout.strip()


def make_repo(path: Path) -> tuple[str, str]:
    """The repo with two commits (the second changes place_order). Returns both shas."""
    (path / "app").mkdir(parents=True)
    (path / "README.md").write_text(README)
    (path / "app" / "api.py").write_text(API)
    (path / "app" / "orders.py").write_text(ORDERS)
    (path / "app" / "db.py").write_text(DB)
    git(path, "init", "-q")
    git(path, "add", ".")
    git(path, "commit", "-q", "-m", "first")
    first = git(path, "rev-parse", "HEAD")
    (path / "app" / "orders.py").write_text(ORDERS_V2)
    git(path, "commit", "-q", "-am", "validate qty")
    return first, git(path, "rev-parse", "HEAD")


def profile(repo_path: Path, commit: str, private: bool = False) -> dict[str, Any]:
    return {
        "repo": {"name": "Tinyshop", "location": str(repo_path), "commit": commit, "owner": "me", "private": private,
                 "modes": ["breakdown", "concepts", "mastery"]},
        "overview": {"one_line": "A small order API over SQLite.", "what_it_does": "Takes orders over HTTP.",
                     "stack": [{"name": "SQLite", "why": "One process serves everything.",
                                "evidence": [{"file": "README.md", "start": 5, "end": 5}]}],
                     "glossary": [{"term": "SKU", "meaning": "A product code."}]},
        "architecture": {
            "summary": "Three layers: HTTP handler, order logic, storage.",
            "diagram": "flowchart LR\n  api --> orders --> db",
            "modules": [
                {"id": "api", "name": "HTTP API", "paths": ["app/api.py"], "role": "Parses requests.",
                 "depends_on": ["orders"], "key_files": [{"file": "app/api.py", "why": "The only handler."}],
                 "deep_dive": "Validates the body, then calls place_order.",
                 "snippets": [{"file": "app/api.py", "start": 4, "end": 10}]},
                {"id": "orders", "name": "Orders", "paths": ["app/"], "role": "The order logic.", "depends_on": ["db"]},
                {"id": "db", "name": "Storage", "paths": ["app/db.py"], "role": "Saves orders."},
            ],
            "reading_order": [{"module": "api", "why": "Start where requests come in."},
                              {"file": "app/orders.py", "why": "Then the logic."}],
        },
        "flows": [{"id": "place", "name": "Placing an order", "trigger": "POST /orders",
                   "steps": [{"file": "app/api.py", "symbol": "handle_post_order", "what": "Check the body"},
                             {"file": "app/orders.py", "symbol": "place_order", "what": "Build the order"},
                             {"file": "app/db.py", "symbol": "save", "what": "Insert the row"}]}],
        "decisions": [
            {"id": "sqlite", "title": "SQLite for storage", "decision": "One SQLite connection.",
             "why": "One process serves everything.", "provenance": "documented",
             "evidence": [{"file": "README.md", "start": 5, "end": 5}], "alternatives": ["Postgres"],
             "tradeoffs": ["No concurrent writers"]},
            {"id": "dataclass", "title": "Orders are dataclasses", "decision": "A plain dataclass.",
             "why": "Probably to keep it simple.", "provenance": "inferred",
             "evidence": [{"file": "app/orders.py", "start": 6, "end": 10}]},
        ],
        "risks": [{"title": "No table creation", "severity": "high", "why": "save fails on a fresh database.",
                   "what_to_check": "Migrations or CREATE TABLE.", "where": [{"file": "app/db.py", "symbol": "save"}]}],
        "review_checklist": ["Does a new endpoint validate its body?"],
        "concepts": [{"topic_id": "be-api-design", "why": "A REST endpoint.", "where": [{"file": "app/api.py"}]},
                     {"topic_id": "be-persistence", "why": "Saving orders."}],
        "proposals": [{"track_id": "backend", "id": "be-tinyshop-idempotency", "name": "Idempotent order creation",
                       "summary": "Making a retried POST create one order.", "prereq_ids": ["be-api-design"],
                       "key_terms": ["idempotency key"], "target_level": 2, "rationale": "Orders can be retried."}],
    }


def track() -> dict[str, Any]:
    return {
        "id": "repo-tinyshop",
        "name": "Tinyshop",
        "description": "Reading Tinyshop's code.",
        "topics": [
            {"id": "rp-tinyshop-architecture", "name": "Tinyshop architecture", "kind": "architecture",
             "summary": "The three layers.", "prereqs": ["be-api-design@1"], "max_level": 3,
             "concepts": ["layers", "request path"]},
            {"id": "rp-tinyshop-orders", "name": "Tinyshop order placement", "kind": "flow", "module": "orders",
             "summary": "How an order is placed.", "prereqs": ["rp-tinyshop-architecture@1", "be-persistence@1"],
             "concepts": ["place_order"]},
        ],
    }


def bank() -> dict[str, Any]:
    return {
        "lessons": [{
            "topic_id": "rp-tinyshop-architecture", "level": 1, "title": "Tinyshop's layers",
            "hook": "Every request passes through three files.",
            "parts": [{
                "skill": "Find the handler", "explanation_md": "Requests arrive in the API module.",
                "snippets": [{"file": "app/api.py", "start": 4, "end": 5,
                              "explain": "`def handle_post_order(request)` is the function the web framework calls "
                                         "for POST /orders.\n\nWhat it shows: a request enters here."}],
                "worked_example": {"problem": "Where does POST /orders start?",
                                   "steps": [{"subgoal": "Find the route", "step": "Open app/api.py",
                                              "why_prompt": "Why there?", "why_answer": "It holds the handler."}],
                                   "final_answer": "handle_post_order"},
                "questions": [{"kind": "locate", "prompt": "Which function handles POST /orders?",
                               "answers": ["app/api.py:handle_post_order"], "explanation": "The only handler.",
                               "key_concept": "request path"}],
            }],
            "key_takeaways": ["api, then orders, then db"], "common_mistakes": [],
        }],
        "questions": [
            {"import_key": "t1", "topic_id": "rp-tinyshop-architecture", "level": 1, "kind": "mcq",
             "prompt": "Which module talks to the database?", "choices": ["Storage", "HTTP API", "Orders"],
             "answer_index": 0, "explanation": "Only app/db.py opens a connection.", "key_concept": "layers",
             "concept_topics": ["be-persistence@1"]},
            {"import_key": "t2", "topic_id": "rp-tinyshop-architecture", "level": 1, "kind": "locate",
             "prompt": "Where is an order saved?", "answers": ["app/db.py:save"], "explanation": "save inserts the row.",
             "key_concept": "layers"},
            {"import_key": "t3", "topic_id": "rp-tinyshop-architecture", "level": 2, "kind": "trace",
             "prompt": "Put the steps of placing an order in order.",
             "steps": [{"file": "app/api.py", "symbol": "handle_post_order", "what": "Check the body"},
                       {"file": "app/orders.py", "symbol": "place_order", "what": "Build the order"},
                       {"file": "app/db.py", "symbol": "save", "what": "Insert the row"}],
             "explanation": "Handler, logic, storage.", "key_concept": "request path"},
            {"import_key": "t4", "topic_id": "rp-tinyshop-orders", "level": 1, "kind": "short",
             "prompt": "What does place_order return?", "snippets": [{"file": "app/orders.py", "start": 13, "end": 16}],
             "rubric": [{"point": "The saved order, with its id set", "topic_id": "be-persistence"}],
             "reference_answer": "The Order, its id from the insert.", "key_concept": "place_order"},
            {"import_key": "t5", "topic_id": "rp-tinyshop-orders", "level": 2, "kind": "short", "decision": "dataclass",
             "prompt": "Why is an order a dataclass?", "rubric": ["A plausible reason that fits the code"],
             "reference_answer": "Plain data with no behaviour.", "key_concept": "place_order"},
        ],
    }


def write_files(data_dir: Path, repo_path: Path, commit: str, private: bool = False, slug: str = "tinyshop",
                **overrides: Any) -> Path:
    """The run's files in data/repos/<slug>/. overrides: profile=, track=, bank= replace a part."""
    folder = data_dir / "repos" / slug
    (folder / "bank").mkdir(parents=True, exist_ok=True)
    (folder / "profile.yaml").write_text(yaml.safe_dump(overrides.get("profile") or profile(repo_path, commit, private)))
    (folder / "track.yaml").write_text(yaml.safe_dump(overrides.get("track") or track()))
    (folder / "bank" / "questions.yaml").write_text(yaml.safe_dump(overrides.get("bank") or bank()))
    return folder


def advanced_bank(first: str, second: str) -> dict[str, Any]:
    """Questions for the other modes: what a change breaks, a planted bug, a review of a change to
    the real code, the PR capstone (the second commit as a PR), and a Defend exchange."""
    return {"questions": [
        {"import_key": "n1", "topic_id": "rp-tinyshop-orders", "level": 3, "kind": "impact",
         "prompt": "If save started raising on a duplicate SKU, what breaks?",
         "target": {"file": "app/db.py", "symbol": "save"},
         "rubric": [{"point": "place_order raises, so the handler returns a 500", "topic_id": "be-persistence"}],
         "reference_answer": "place_order lets it escape; nothing catches it.", "key_concept": "place_order"},
        {"import_key": "b1", "topic_id": "rp-tinyshop-orders", "level": 3, "kind": "planted_bug",
         "prompt": "One line of place_order was changed. Which, and what does it break?",
         "bug": {"file": "app/orders.py", "start": 13, "end": 16, "line": 15, "replace": "    order.id = 0"},
         "rubric": ["The order is never saved, and every id is 0"], "key_concept": "place_order"},
        {"import_key": "r1", "topic_id": "rp-tinyshop-orders", "level": 4, "kind": "review_diff",
         "prompt": "Review this change to the handler.",
         "diff": {"file": "app/api.py", "start": 7, "end": 8,
                  "after": '    if "sku" not in body or body["qty"] < 0:\n        return {"status": 400}'},
         "rubric": ["body['qty'] raises KeyError when qty is missing", "qty of 0 is still accepted"],
         "key_concept": "place_order"},
        {"import_key": "pr1", "topic_id": "rp-tinyshop-orders", "level": 4, "kind": "review_diff",
         "prompt": "Review this PR as if it were yours to approve.",
         "pr": {"url": "https://github.com/acme/tinyshop/pull/7", "title": "Validate qty", "base": first,
                "head": second, "raised": ["The ValueError isn't caught: the handler returns a 500"]},
         "rubric": ["Notices qty is validated after the SKU but before saving"], "key_concept": "place_order"},
        {"import_key": "d1", "topic_id": "rp-tinyshop-orders", "level": 4, "kind": "scenario", "mode": "defend",
         "decision": "dataclass", "prompt": "Defend orders being plain dataclasses whose id is set after saving.",
         "rubric": [{"point": "Plain data keeps the logic testable without a database", "topic_id": "be-persistence"}],
         "reference_answer": "Simple data, persistence at the edge.", "key_concept": "place_order",
         "follow_ups": [{"question": "What if save fails halfway?", "answer": "The order has id 0 but exists.",
                         "points": ["Notices the half-made order"]}]},
    ]}
