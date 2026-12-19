"""Codebases: importing a repo's files, the private store, and how its topics fit the app."""

from pathlib import Path

import pytest
import yaml
from repo_fixture import bank, make_repo, profile, track, write_files
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.curriculum.loader import load_curriculum
from swe_tutor.db.models import Attempt, ChatMessage, Item, Lesson, Repo, ReviewUnit
from swe_tutor.engine import codebase, mastery, repo_import, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.graph import load_graph

CURRICULUM = PROJECT_ROOT / "curriculum"


@pytest.fixture
def code(tmp_path) -> tuple[Path, str, str]:
    """A git repo with two commits: (path, first sha, second sha)."""
    path = tmp_path / "tinyshop"
    first, second = make_repo(path)
    return path, first, second


def additions() -> Path:
    return get_settings().added_topics_path  # the test's own data folder (conftest), never yours


def do_import(db: Session, folder: Path) -> repo_import.ImportReport:
    return repo_import.import_repo(db, folder, CURRICULUM, additions())


def imported(db: Session, code, private: bool = False, **overrides) -> tuple[Repo, repo_import.ImportReport]:
    path, first, _ = code
    folder = write_files(get_settings().data_dir, path, first, private=private, **overrides)
    report = do_import(db, folder)
    assert not report.errors, report.as_dict()
    return codebase.by_slug(db, "tinyshop"), report


# ---------------------------------------------------------------- importing


def test_import_creates_the_repo_its_track_and_its_bank(db, code):
    repo, report = imported(db, code)
    assert report.created and report.topics == 2 and report.questions_added == 5 and report.lessons_added == 1
    graph = load_graph(db)
    assert graph.track_topics("repo-tinyshop") == ["rp-tinyshop-architecture", "rp-tinyshop-orders"]
    # Targets follow the modes: Codebase mastery is L4, no deeper than a topic's own max_level.
    assert graph.topics["rp-tinyshop-architecture"].target_level == 3
    assert graph.topics["rp-tinyshop-orders"].target_level == 4
    assert repo.commit_sha == code[1] and repo.owner == "me" and repo.modes == ["breakdown", "concepts", "mastery"]
    profile_ = repo.profile
    assert [m["id"] for m in profile_["architecture"]["modules"]] == ["api", "orders", "db"]
    assert profile_["architecture"]["modules"][0]["snippets"][0]["text"].startswith("def handle_post_order")
    assert [d["provenance"] for d in profile_["decisions"]] == ["documented", "inferred"]
    assert codebase.concept_topics(graph, repo) == ["be-api-design", "be-persistence"]
    # A snippet's code goes into the question, headed by where it's from.
    t4 = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.data["import_key"] == "t4")
    assert "`app/orders.py` lines 13-16" in t4.prompt and "def place_order" in t4.prompt
    assert t4.data["rubric_topics"] == ["be-persistence"]
    # An inferred reason is asked as a likely one.
    t5 = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.data["import_key"] == "t5")
    assert repo_import.INFERRED_NOTE in t5.prompt and t5.data["provenance"] == "inferred"
    # The lesson and its check question come from the bank.
    lesson = db.scalars(select(Lesson).where(Lesson.topic_id == "rp-tinyshop-architecture")).one()
    check_id = lesson.content["parts"][0]["item_ids"][0]
    assert db.get(Item, check_id).kind == "locate"


def test_import_is_idempotent(db, code):
    imported(db, code)
    again = do_import(db, codebase.repo_dir("tinyshop"))
    assert again.unchanged and again.questions_added == 0


@pytest.mark.parametrize("breaks, message", [
    (lambda b: b["questions"][1].update(answers=["app/nowhere.py"]), "isn't in the repo"),
    (lambda b: b["questions"][1].update(answers=["app/db.py:delete"]), "'delete' isn't in 'app/db.py'"),
    (lambda b: b["questions"][3]["snippets"][0].update(text="def place_order(sku):\n    pass"), "quote it exactly"),
    (lambda b: b["questions"][3]["snippets"][0].update(end=99), "aren't inside"),
    (lambda b: b["questions"][0].update(choices=["The storage module, the only one that opens a connection to "
                                                 "SQLite and runs the INSERT", "HTTP", "Orders"]),
     "failed the mcq checks"),
    (lambda b: b["questions"][4].update(kind="mcq", choices=["a", "b"], answer_index=0), "is inferred"),
    (lambda b: b["questions"][0].update(topic_id="be-api-design"), "isn't one of the repo's topics"),
])
def test_import_rejects_what_does_not_match_the_code(db, code, breaks, message):
    path, first, _ = code
    b = bank()
    breaks(b)
    folder = write_files(get_settings().data_dir, path, first, bank=b)
    report = do_import(db, folder)
    assert any(message in str(e) for e in report.errors), report.as_dict()["errors"]
    assert report.questions_added == 4  # the rest still go in


def test_a_lesson_snippet_is_followed_by_its_explanation(db, code):
    imported(db, code)
    lesson = db.scalars(select(Lesson).where(Lesson.topic_id == "rp-tinyshop-architecture")).one()
    md = lesson.content["parts"][0]["explanation_md"]
    code_fence = md.index("```python\ndef handle_post_order(request):")
    explain = md.index("```explain\n`def handle_post_order(request)` is the function")
    # The explanation comes straight after the code's closing fence, and the quote is still exact.
    assert md[code_fence:explain].endswith('"""POST /orders: validate, then place the order."""\n```\n\n')
    assert md.rstrip().endswith("What it shows: a request enters here.\n```")


def test_check_warns_about_a_lesson_snippet_without_an_explanation(code, tmp_path):
    path, first, _ = code
    b = bank()
    del b["lessons"][0]["parts"][0]["snippets"][0]["explain"]
    report = repo_import.check(write_files(get_settings().data_dir, path, first, bank=b))
    assert not report.errors, report.as_dict()["errors"]
    assert any("explain" in str(w) and "snippets[0]" in str(w) for w in report.warnings), report.as_dict()
    assert report.lessons_added == 1  # still imported


def test_an_explanation_cannot_open_a_code_fence(db, code):
    path, first, _ = code
    b = bank()
    b["lessons"][0]["parts"][0]["snippets"][0]["explain"] = "```python\nx = 1\n```"
    report = do_import(db, write_files(get_settings().data_dir, path, first, bank=b))
    assert any("single backticks" in str(e) for e in report.errors), report.as_dict()["errors"]


def test_import_rejects_a_commit_that_is_not_in_the_repo(db, code):
    path, _, _ = code
    folder = write_files(get_settings().data_dir, path, "0" * 40)
    report = do_import(db, folder)
    assert report.errors and "isn't in the repo" in str(report.errors[0])
    assert codebase.by_slug(db, "tinyshop") is None


def test_topic_ids_must_be_named_for_the_repo(db, code):
    t = track()
    t["topics"][0]["id"] = "architecture"
    path, first, _ = code
    report = do_import(db, write_files(get_settings().data_dir, path, first, track=t))
    assert any("must start with 'rp-tinyshop-'" in str(e) for e in report.errors)


def test_a_new_commit_retires_questions_whose_quoted_code_changed(db, code):
    repo, _ = imported(db, code)
    path, _, second = code
    p = profile(path, second)
    write_files(get_settings().data_dir, path, second, profile=p)
    report = do_import(db, codebase.repo_dir("tinyshop"))
    assert report.stale == ["t4"] and report.questions_retired == 1, report.as_dict()
    live = {i.data["import_key"] for i in db.scalars(select(Item).where(Item.repo_id == repo.id, Item.retired.is_(False)))}
    assert "t4" not in live and {"t1", "t2", "t3", "t5"} <= live
    # Rewritten for the new code, it comes back.
    b = bank()
    b["questions"][3]["snippets"][0].update(start=13, end=18)
    b["questions"][3]["prompt"] = "What does place_order return now?"
    write_files(get_settings().data_dir, path, second, profile=p, bank=b)
    report = do_import(db, codebase.repo_dir("tinyshop"))
    assert report.questions_added == 1 and not report.errors


def test_a_question_removed_from_the_bank_is_retired(db, code):
    repo, _ = imported(db, code)
    path, first, _ = code
    b = bank()
    b["questions"] = b["questions"][:2]
    write_files(get_settings().data_dir, path, first, bank=b)
    report = do_import(db, codebase.repo_dir("tinyshop"))
    assert report.questions_retired == 3


def test_check_writes_nothing(code, monkeypatch):
    from swe_tutor.db.base import init_engine, session_scope

    path, first, _ = code
    folder = write_files(get_settings().data_dir, path, first)
    report = repo_import.check(folder)
    assert not report.errors and report.questions_added == 5
    assert not (folder / "imported-track.yaml").exists()
    init_engine(":memory:")
    with session_scope() as db:
        assert db.scalar(select(Repo.id)) is None


def test_a_broken_imported_track_never_stops_the_app_starting(db, code, caplog):
    imported(db, code)
    folder = codebase.repo_dir("tinyshop")
    data = yaml.safe_load((folder / "imported-track.yaml").read_text())
    data["topics"][0]["prereqs"] = ["no-such-topic"]
    (folder / "imported-track.yaml").write_text(yaml.safe_dump(data))
    load_curriculum(db, CURRICULUM, additions())  # left out with a warning, not an error
    assert "codebase tinyshop left out" in caplog.text
    # Its topics stay (questions refer to them), so nothing you've done on it is lost.
    assert "rp-tinyshop-architecture" in load_graph(db).topics


# ---------------------------------------------------------------- private codebases


def test_a_private_repo_keeps_its_code_out_of_the_shared_database(db, code):
    repo, _ = imported(db, code, private=True)
    assert repo.private
    raw = db.execute(text("SELECT prompt, data FROM items WHERE repo_id = :r"), {"r": repo.id}).all()
    assert raw and all(prompt == "" for prompt, _ in raw)
    assert not any("place_order" in data or "handle_post_order" in data for _, data in raw)
    profile_raw = db.execute(text("SELECT profile FROM repos")).scalar()
    assert "SQLite" not in profile_raw and "private" in profile_raw
    lesson_raw = db.execute(text("SELECT content FROM lessons WHERE topic_id LIKE 'rp-%'")).scalar()
    assert "handle_post_order" not in lesson_raw
    # ...and it's all there in the app, from the local store.
    db.expire_all()
    t4 = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.data.get("import_key") == "t4")
    assert "def place_order" in t4.prompt
    assert db.get(Repo, repo.id).profile["overview"]["stack"][0]["name"] == "SQLite"
    assert (codebase.repo_dir("tinyshop") / "private.db").exists()


def test_answers_and_chats_on_a_private_repo_stay_local(db, code):
    repo, _ = imported(db, code, private=True)
    item = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.data.get("import_key") == "t4")
    db.add(Attempt(item_id=item.id, context="practice", response={"text": "It returns order with save(order)"},
                   score=0.9, feedback={"verdict": "correct", "feedback": "Yes: `order.id = save(order)`"}))
    db.add(ChatMessage(thread=f"item:{item.id}", role="user", content="what does save(order) do?"))
    db.flush()
    raw = db.execute(text("SELECT response, feedback FROM attempts")).one()
    assert "save(order)" not in raw[0] + raw[1] and "correct" in raw[1]
    assert "save(order)" not in db.execute(text("SELECT content FROM chat_messages")).scalar()
    db.expire_all()
    attempt = db.scalars(select(Attempt)).one()
    assert attempt.response["text"].startswith("It returns order")
    assert db.scalars(select(ChatMessage)).one().content == "what does save(order) do?"


def test_a_kept_tutor_answer_on_a_private_repo_stays_local(db, code):
    from swe_tutor.engine import clarifications

    repo, _ = imported(db, code, private=True)
    item = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)))
    clarifications.create(db, item.topic_id, 1, "Saving", "What does save(order) return?", "The new `order.id`.")
    raw = db.execute(text("SELECT question, answer FROM clarifications")).one()
    assert "save(order)" not in raw[0] + raw[1] and "order.id" not in raw[1]
    db.expire_all()
    kept = clarifications.for_lesson(db, item.topic_id, 1)[0]
    assert kept.question == "What does save(order) return?" and kept.answer == "The new `order.id`."


def test_lesson_help_on_a_private_repo_stays_local(db, code):
    from swe_tutor.db.models import LessonHelp
    from swe_tutor.engine import lesson_help

    repo, _ = imported(db, code, private=True)
    item = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)))
    db.add(LessonHelp(topic_id=item.topic_id, level=1, part="Saving", kind="example", focus="save(order)",
                      content={"fits": True, "title": "Saving an order", "body_md": "`order.id = save(order)`"}))
    db.flush()
    raw = db.execute(text("SELECT focus, content FROM lesson_help")).one()
    assert "save(order)" not in raw[0] + raw[1] and "Saving an order" not in raw[1]
    db.expire_all()
    kept = lesson_help.for_lesson(db, item.topic_id, 1)[0]
    assert kept.focus == "save(order)" and kept.content["body_md"] == "`order.id = save(order)`"



def test_making_a_repo_private_moves_what_is_already_stored(db, code):
    repo, _ = imported(db, code)
    item = db.scalars(select(Item).where(Item.repo_id == repo.id)).first()
    db.add(Attempt(item_id=item.id, context="practice", response={"text": "my answer"}, score=1.0, feedback={}))
    db.flush()
    codebase.set_private(db, repo, True)
    assert "my answer" not in db.execute(text("SELECT response FROM attempts")).scalar()
    assert "SQLite" not in db.execute(text("SELECT profile FROM repos")).scalar()
    db.expire_all()
    assert db.scalars(select(Attempt)).one().response["text"] == "my answer"


# ---------------------------------------------------------------- learning a codebase


def test_modes_set_how_deep_its_topics_go(db, code):
    repo, _ = imported(db, code)
    codebase.set_modes(db, repo, ["breakdown", "defend"])
    assert load_graph(db).topics["rp-tinyshop-orders"].target_level == 5
    load_curriculum(db, CURRICULUM, additions())  # the next sync keeps it
    assert load_graph(db).topics["rp-tinyshop-orders"].target_level == 5
    assert load_graph(db).topics["rp-tinyshop-architecture"].target_level == 3  # its own max_level


def test_daily_sessions_never_start_a_repo_topic_but_review_it(db, code):
    repo, _ = imported(db, code)
    graph = load_graph(db)
    for t in ("be-api-design", "be-persistence"):
        for lvl in (1, 2):
            mastery.infer_known(db, t, lvl)
    steps = sess.plan_daily(db, graph, consume_recall=False)
    assert not any(st["topic_id"].startswith("rp-") for st in steps)
    # Its concepts join your goals while it's active.
    from swe_tutor.engine import interview

    assert {"be-api-design", "be-persistence"} <= set(interview.steering(db, graph, mastery.topic_edges(db)).goals)
    # A learned repo level's review comes up in a daily session.
    mastery.infer_known(db, "rp-tinyshop-architecture", 1)
    scheduler.ensure_unit(db, "rp-tinyshop-architecture", 1, when=scheduler.now_utc().replace(year=2000))
    db.get(ReviewUnit, ("rp-tinyshop-architecture", 1)).due = scheduler.now_utc().replace(year=2001)
    db.flush()
    steps = sess.plan_daily(db, load_graph(db), consume_recall=False)
    assert {"type": "review", "topic_id": "rp-tinyshop-architecture", "level": 1} in steps
    # ...but never on the phone.
    assert not any(u.topic_id.startswith("rp-") for u in sess.pocket_units(db, load_graph(db))[0])


def test_a_repo_session_teaches_its_topics_from_the_bank_without_writing(db, code, fake_llm):
    repo, _ = imported(db, code)
    mastery.infer_known(db, "be-api-design", 1)
    db.flush()
    s = codebase.start_session(db, repo)
    assert s.kind == "codebase"
    assert [st["topic_id"] for st in s.state["queue"]][:2] == ["rp-tinyshop-architecture"] * 2
    served = []
    for _ in range(12):
        cur = sess.current(db, s)
        if cur["type"] == "complete":
            break
        served.append(cur["type"])
        if cur["type"] == "lesson":
            sess.advance(db, s)
            continue
        item = cur["item"]
        if item["kind"] == "mcq":
            response = {"choice": db.get(Item, item["id"]).data["answer_index"]}
        elif item["kind"] == "locate":
            response = {"text": db.get(Item, item["id"]).data["answers"][0]}
        elif item["kind"] == "trace":
            response = {"lines": db.get(Item, item["id"]).data["lines"]}
        else:
            response = {"text": "x"}
        sess.submit(db, s, response, confidence=3, duration_ms=20_000)
        sess.advance(db, s)
    assert "lesson" in served and "item" in served
    assert not [c for c in fake_llm if c[0] in ("items", "lesson", "retest")]  # nothing written
    assert mastery.topic_edges(db).get("rp-tinyshop-architecture", 0) >= 1


def test_with_nothing_of_its_own_open_a_repo_session_teaches_the_concepts_in_the_way(db, code):
    repo, _ = imported(db, code)
    steps = codebase.plan_session(db, load_graph(db), repo)
    assert steps and {st["topic_id"] for st in steps} <= {"be-api-design", "be-persistence", "be-web-frameworks"} | \
        set(load_graph(db).ancestors("be-api-design"))


def test_its_page_shows_the_path_its_sessions_teach(db, code):
    """With nothing of its own open, a session teaches the topics in the way: the page lists the same
    ones (most fundamental first, with how far each has to go), and each step says what it's for."""
    repo, _ = imported(db, code)
    graph = load_graph(db)
    edges = mastery.topic_edges(db)
    way = codebase.on_the_way(graph, edges, repo)
    assert way["towards"] == {"id": "rp-tinyshop-architecture", "name": graph.topics["rp-tinyshop-architecture"].name}
    ids = [s["id"] for s in way["steps"]]
    assert "be-api-design" in ids and not any(i.startswith("rp-") for i in ids)
    for i, s in enumerate(way["steps"]):
        assert s["edge"] < s["need"] and s["name"] == graph.topics[s["id"]].name
        assert not graph.ancestors(s["id"]) & set(ids[i + 1:])  # nothing it builds on comes after it
    assert way["levels_left"] == sum(s["need"] - s["edge"] for s in way["steps"])
    steps = codebase.plan_session(db, graph, repo)
    assert steps and {st["topic_id"] for st in steps} <= set(ids)
    assert all(st["towards"] == way["towards"] for st in steps)
    # Once everything in the way is deep enough, nothing is shown.
    assert codebase.on_the_way(graph, {t: 5 for t in graph.topics if not t.startswith("rp-")}, repo) is None


def test_an_empty_bank_writes_nothing_and_asks_for_a_top_up(db, code):
    from swe_tutor.engine import prepare

    b = bank()
    b["questions"] = [q for q in b["questions"] if q["topic_id"] != "rp-tinyshop-orders"]
    repo, _ = imported(db, code, bank=b)
    graph = load_graph(db)
    steps = [{"type": "practice", "topic_id": "rp-tinyshop-orders", "level": 1}]
    assert prepare.needs(db, graph, steps, set()) == []
    assert codebase.select_item(db, graph, "rp-tinyshop-orders", 1, ["short"]) is None
    gaps = {(r["topic_id"], r["level"]) for r in codebase.stock(db, graph, repo) if r["needs_topup"]}
    assert ("rp-tinyshop-orders", 1) in gaps


def test_repo_answers_count_on_the_concepts_they_show(db, code):
    repo, _ = imported(db, code)
    graph = load_graph(db)
    item = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.data["import_key"] == "t1")
    attempt = Attempt(item_id=item.id, context="practice", response={"choice": 0}, score=1.0, feedback={})
    db.add(attempt)
    db.flush()
    credited = codebase.concept_evidence(db, graph, item, attempt, mastery.Evidence(1.0, 1.0))
    assert credited == ["be-persistence"]
    assert db.get(mastery.Mastery, ("be-persistence", 1)).direct_attempts == 1


def test_locate_and_trace_are_marked_mechanically(db, code):
    from swe_tutor.llm import grade

    repo, _ = imported(db, code)
    items = {i.data["import_key"]: i for i in db.scalars(select(Item).where(Item.repo_id == repo.id))
             if i.data.get("import_key")}
    assert grade.grade(items["t2"], {"text": "`app/db.py::save()`"}).score == 1.0
    assert grade.grade(items["t2"], {"text": "app/db.py"}).score == grade.LOCATE_FILE_ONLY
    assert grade.grade(items["t2"], {"text": "app/api.py"}).score == 0.0
    lines = items["t3"].data["lines"]
    assert grade.grade(items["t3"], {"lines": lines}).score == 1.0
    assert grade.grade(items["t3"], {"lines": lines[::-1]}).score < mastery.CORRECT_SCORE


def test_concept_diagnostic_covers_the_repos_concepts(db, code):
    repo, _ = imported(db, code)
    s = codebase.concept_diagnostic(db, repo)
    d = s.state["diagnostic"]
    assert set(d["topics"]) == {"be-api-design", "be-persistence"} and d["label"] == "tinyshop"
    assert d["track_id"] is None


def test_approving_a_proposal_adds_the_topic_and_its_goal(db, code):
    repo, _ = imported(db, code)
    added = codebase.decide_proposals(db, repo, ["be-tinyshop-idempotency"], [])
    assert added == ["be-tinyshop-idempotency"]
    graph = load_graph(db)
    assert "be-tinyshop-idempotency" in codebase.concept_topics(graph, repo)
    # A re-import keeps it.
    path, first, _ = code
    write_files(get_settings().data_dir, path, first, bank={**bank(), "questions": bank()["questions"][:4]})
    do_import(db, codebase.repo_dir("tinyshop"))
    assert "be-tinyshop-idempotency" in codebase.concept_topics(load_graph(db), codebase.by_slug(db, "tinyshop"))



def test_an_active_codebase_s_concepts_are_listed_among_the_goals(db, code):
    from swe_tutor.api.content import list_goals

    repo, _ = imported(db, code)
    [entry] = list_goals(db=db)["automatic"]
    assert entry["kind"] == "codebase" and entry["link"] == f"/codebases/{repo.slug}"
    assert [t["id"] for t in entry["topics"]] == codebase.concept_topics(load_graph(db), repo)


# ---------------------------------------------------------------- the vault


def test_the_vault_gets_the_breakdown_and_a_private_repo_keeps_its_code_out(db, code, tmp_path):
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    vault = Vault(tmp_path / "vault")
    vault.ensure()
    repo, _ = imported(db, code)
    graph = load_graph(db)
    notes.write_codebase_note(db, graph, repo, vault)
    text_ = (tmp_path / "vault" / "Software engineering" / "Codebases" / "Tinyshop.md").read_text()
    assert "## Decisions" in text_ and "(documented)" in text_ and "(inferred)" in text_
    assert "[[Tinyshop architecture]]" in text_ and "## The ideas it uses" in text_

    item = next(i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.data["import_key"] == "t4")
    db.add(Attempt(item_id=item.id, context="practice", response={"text": "it returns save(order)"}, score=0.2,
                   feedback={"verdict": "incorrect"}))
    db.flush()
    notes.write_topic_note(db, graph, "rp-tinyshop-orders", vault)
    topic_note = (tmp_path / "vault" / "Software engineering" / "Topics" / "Tinyshop order placement.md").read_text()
    assert "def place_order" in topic_note  # a public codebase's questions are self-tests like any other

    codebase.set_private(db, repo, True)
    p = repo.profile
    p["architecture"]["modules"][0]["deep_dive"] = "Look:\n```python\nsecret_function()\n```"
    repo.profile = dict(p)
    db.flush()
    notes.write_codebase_note(db, graph, repo, vault)
    notes.write_topic_note(db, graph, "rp-tinyshop-orders", vault)
    notes.write_mistakes_note(db, graph, vault)
    assert "secret_function" not in (tmp_path / "vault" / "Software engineering" / "Codebases" / "Tinyshop.md").read_text()
    topic_note = (tmp_path / "vault" / "Software engineering" / "Topics" / "Tinyshop order placement.md").read_text()
    assert "def place_order" not in topic_note and "save(order)" not in topic_note
    assert "save(order)" not in (tmp_path / "vault" / "Software engineering" / "Mistakes.md").read_text()


# ---------------------------------------------------------------- the API


@pytest.fixture
def client(tmp_path, monkeypatch, code):
    """The app started with a codebase's files in its data folder (imported on start)."""
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    path, first, _ = code
    write_files(get_settings().data_dir, path, first)
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_codebases_api(client, code):
    listed = client.get("/api/codebases").json()
    assert [c["slug"] for c in listed["codebases"]] == ["tinyshop"]  # imported on start
    assert listed["commands"]["add"].startswith("/codebase-profile")
    d = client.get("/api/codebases/tinyshop").json()
    assert [t["id"] for t in d["topics"]] == ["rp-tinyshop-architecture", "rp-tinyshop-orders"]
    assert d["breakdown"]["decisions"][1]["provenance"] == "inferred"
    assert {c["id"] for c in d["concepts"]} == {"be-api-design", "be-persistence"}
    assert d["on_the_way"]["towards"]["id"] == "rp-tinyshop-architecture" and d["on_the_way"]["levels_left"] > 0
    f = client.get("/api/codebases/tinyshop/file", params={"path": "app/db.py"}).json()
    assert f["lines"][5] == "def save(order):" and f["commit"] == code[1]
    assert client.get("/api/codebases/tinyshop/file", params={"path": "nope.py"}).status_code == 404
    d = client.patch("/api/codebases/tinyshop", json={"modes": ["breakdown", "navigate"]}).json()
    assert d["target"] == 3 and d["modes"] == ["breakdown", "navigate"]
    assert client.patch("/api/codebases/tinyshop", json={"modes": ["nope"]}).status_code == 422
    r = client.post("/api/codebases/tinyshop/diagnostic").json()
    assert r["session_id"]
    assert client.get("/api/codebases/missing").status_code == 404
    assert client.post("/api/sessions/diagnostic", json={"track_id": "repo-tinyshop"}).status_code == 400
    # Today lists it, and never suggests its topics as new ones.
    today = client.get("/api/today").json()
    assert [c["slug"] for c in today["codebases"]] == ["tinyshop"]
    assert not any(f["topic_id"].startswith("rp-") for f in today["frontier"])


def test_codebase_routes_never_reach_the_phone():
    from swe_tutor.capabilities import cloud_allows

    for path in ("/api/codebases", "/api/codebases/x", "/api/codebases/x/file"):
        assert not cloud_allows("GET", path)
    assert not cloud_allows("POST", "/api/codebases/x/session")


# ---------------------------------------------------------------- the other modes


@pytest.fixture
def advanced(db, code):
    """The repo with questions for every mode, and all modes on."""
    from repo_fixture import advanced_bank

    repo, _ = imported(db, code)
    folder = codebase.repo_dir("tinyshop")
    (folder / "bank" / "advanced.yaml").write_text(yaml.safe_dump(advanced_bank(code[1], code[2])))
    report = do_import(db, folder)
    assert not report.errors and report.questions_added == 5, report.as_dict()
    items = {i.data["import_key"]: i for i in db.scalars(select(Item).where(Item.repo_id == repo.id))
             if i.data.get("import_key")}
    return repo, items


class Marker:
    """Claude, faked: every rubric point met, and the interviewer asks its first follow-up once."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.asked = False

    def __call__(self, purpose, system, prompt, output, **_kw):
        from swe_tutor.llm.schemas import AnswerGrade, FollowUpChoice

        self.calls.append(purpose)
        if output is FollowUpChoice:
            choice, self.asked = (-1 if self.asked else 0), True
            return FollowUpChoice(choice=choice)
        if issubclass(output, AnswerGrade):  # an interview's, or a study question's (StudyGrade)
            marker = "Points (numbered):\n" if "Points (numbered):\n" in prompt else "Rubric (key points):\n"
            section = prompt.split(marker, 1)[1].split("\n\n", 1)[0]
            n = sum(1 for line in section.splitlines() if line[:1].isdigit())
            return output.model_validate({"points": [{"asked_for": "it", "met": "yes", "note": "n"}] * n,
                                          "misconceptions": [], "feedback": "Good."})
        raise AssertionError(f"unexpected call {purpose} {output}")


@pytest.fixture
def marker(monkeypatch):
    from swe_tutor.llm.client import llm

    m = Marker()
    monkeypatch.setattr(llm, "structured", m)
    return m


def test_the_other_modes_questions_are_built_from_the_real_code(advanced, code):
    _, items = advanced
    impact = items["n1"]
    assert impact.data["callers"] == ["app/db.py", "app/orders.py"] and impact.data["mode"] == "navigate"
    assert "`app/orders.py`" in impact.data["reference_answer"]
    bug = items["b1"]
    assert bug.data["lines"][2] == "    order.id = 0" and bug.data["bug_line"] == 3
    assert bug.data["original"] == "    order.id = save(order)" and "order.id = 0" not in bug.prompt  # shown as lines
    diff = items["r1"]
    assert "```diff" in diff.prompt and "@@ -7,2 +7,2 @@" in diff.prompt and diff.data["mode"] == "review"
    pr = items["pr1"]
    assert pr.data["capstone"] and "+    if qty < 1:" in pr.prompt
    assert "The ValueError isn't caught: the handler returns a 500 (raised in the PR's review)" in pr.data["rubric"]
    defend = items["d1"]
    assert defend.data["interview"]["follow_ups"][0]["question"] == "What if save fails halfway?"
    assert defend.data["interview"]["points"][0]["topic_id"] == "be-persistence"
    assert repo_import.INFERRED_NOTE in defend.prompt  # its decision is inferred


@pytest.mark.parametrize("q, message", [
    ({"kind": "planted_bug", "bug": {"file": "app/orders.py", "start": 13, "end": 16, "line": 15,
                                     "replace": "    order.id = save(order)"}, "rubric": ["x"]}, "must change the line"),
    ({"kind": "planted_bug", "bug": {"file": "app/orders.py", "start": 13, "end": 16, "line": 2, "replace": "x"},
      "rubric": ["x"]}, "must be inside lines"),
    ({"kind": "impact", "target": {"file": "app/db.py"}, "rubric": ["x"]}, "needs target"),
    ({"kind": "review_diff", "pr": {"url": "https://github.com/a/b/pull/1", "base": "f" * 40, "head": "e" * 40},
      "rubric": ["x"]}, "isn't in the repo"),
    ({"kind": "review_diff", "prompt": "```diff\n-a\n+b\n```", "rubric": ["x"]}, "built from the code"),
    ({"kind": "mcq", "mode": "gossip", "choices": ["a", "b"], "answer_index": 0}, "mode must be one of"),
])
def test_questions_for_the_other_modes_must_match_the_code(db, code, q, message):
    path, first, _ = code
    b = bank()
    b["questions"].append({"import_key": "x1", "topic_id": "rp-tinyshop-orders", "level": 3, "prompt": "Q?", **q})
    report = do_import(db, write_files(get_settings().data_dir, path, first, bank=b))
    assert any(message in str(e) for e in report.errors), report.as_dict()["errors"]


def test_a_mode_s_questions_come_only_while_it_is_on(db, advanced):
    repo, items = advanced
    graph = load_graph(db)
    served = codebase.select_item(db, graph, "rp-tinyshop-orders", 3, ["impact", "planted_bug"])
    assert served is None  # Navigate and Code review are off
    codebase.set_modes(db, repo, [*repo.modes, "navigate"])
    served = codebase.select_item(db, graph, "rp-tinyshop-orders", 3, ["impact", "planted_bug"])
    assert served.id == items["n1"].id
    assert codebase.questions_by_mode(db, repo)["review"] == 3


def test_a_planted_bug_is_the_line_then_what_it_breaks(db, advanced, marker):
    from swe_tutor.llm import grade

    bug = advanced[1]["b1"]
    assert grade.grade(bug, {"line": 1, "text": "it's wrong"}).score == 0.0
    right = grade.grade(bug, {"line": 3, "text": "The order is never saved"})
    assert right.score == 1.0 and right.feedback["original"] == "    order.id = save(order)"


def test_an_l4_question_with_follow_ups_is_an_interviewer_exchange(db, advanced, marker):
    repo, items = advanced
    codebase.set_modes(db, repo, ["breakdown", "concepts", "mastery", "defend"])
    for t, lvl in (("be-api-design", 2), ("be-persistence", 2), ("rp-tinyshop-architecture", 3)):
        mastery.infer_known(db, t, lvl)
    for lvl in (1, 2, 3):
        mastery.infer_known(db, "rp-tinyshop-orders", lvl)
    s = codebase.start_session(db, repo)
    state = sess._state(s)
    state["queue"] = [{"type": "practice", "topic_id": "rp-tinyshop-orders", "level": 4, "repo": "tinyshop"}]
    sess._save(s, state)
    db.flush()
    # Only the scenario with follow-ups is unseen at L4 among the modes on (review is off).
    cur = sess.current(db, s)
    assert cur["context"] == "interview" and cur["item"]["id"] == items["d1"].id
    assert cur["interview"]["provenance"] == "codebase" and cur["interview"]["codebase"] == "Tinyshop"
    first = sess.submit(db, s, {"text": "Plain data keeps logic testable."}, confidence=3, duration_ms=60_000)
    assert first["followup"]["question"] == "What if save fails halfway?"
    done = sess.submit(db, s, {"text": "It exists with id 0."}, confidence=3, duration_ms=60_000)
    assert done["score"] == 1.0
    # A codebase exchange counts on the concepts it shows at full weight.
    ev = {e["topic_id"]: e for e in db.get(Attempt, done["attempt_id"]).feedback["evidence"]}
    assert "be-persistence" in ev
    assert mastery.topic_edges(db).get("rp-tinyshop-orders", 0) >= 3


def test_linked_past_work_brings_its_defend_questions_into_drills(db, advanced):
    from swe_tutor.db.models import JobApplication
    from swe_tutor.engine import interview

    repo, items = advanced
    past = JobApplication(company="Tinyshop", role="Past experience: an order API", profile={"experience": True},
                          state={}, debriefs=[], reviewed_at=scheduler.now_utc())
    job = JobApplication(company="Acme", role="Backend", state={}, debriefs=[], reviewed_at=scheduler.now_utc(),
                         profile={"rounds": [{"type": "knowledge", "minutes": 30, "format": {}}]})
    db.add_all([past, job])
    db.flush()
    with pytest.raises(ValueError):
        codebase.link_past_work(db, repo, job.id)  # only past work
    codebase.link_past_work(db, repo, past.id)
    steps = interview.experience_steps(db, job, set())
    assert [st["item_id"] for st in steps] == [items["d1"].id] and steps[0]["application_id"] == past.id


def test_a_repo_can_fold_into_a_curriculum_track_keeping_its_mastery(db, code):
    path, first, _ = code
    mastery.infer_known(db, "cb-architecture", 1)
    p = profile(path, first)
    p["repo"].update(track="codebase", name="SWE Tutor")
    b = {"questions": [{"import_key": "f1", "topic_id": "cb-architecture", "level": 2, "kind": "locate",
                        "prompt": "Where is an order saved?", "answers": ["app/db.py:save"], "key_concept": "x"}]}
    folder = write_files(get_settings().data_dir, path, first, bank=b, slug="swe-tutor", profile=p)
    (folder / "track.yaml").unlink()  # its topics are the track's
    report = do_import(db, folder)
    assert not report.errors, report.as_dict()
    repo = codebase.by_slug(db, "swe-tutor")
    graph = load_graph(db)
    assert codebase.track_id(repo) == "codebase" and not (folder / "imported-track.yaml").exists()
    assert codebase.repo_topics(graph, repo) == graph.track_topics("codebase")
    assert mastery.topic_edges(db)["cb-architecture"] == 1  # your mastery is where it was
    item = db.scalars(select(Item).where(Item.repo_id == repo.id)).one()
    assert item.topic_id == "cb-architecture"
    assert codebase.for_topic(db, graph, "cb-architecture").id == repo.id
    # Still a curriculum track: daily sessions may start it, and its questions are written as before.
    assert not codebase.is_repo_topic(graph, "cb-architecture")
    # A private repo can't fold in.
    p["repo"]["private"] = True
    write_files(get_settings().data_dir, path, first, bank=b, slug="swe-tutor", profile=p)
    (folder / "track.yaml").unlink()
    assert any("private repo can't fold" in str(e) for e in do_import(db, folder).errors)


def test_an_unreadable_bank_file_retires_nothing(db, code):
    repo, _ = imported(db, code)
    (codebase.repo_dir("tinyshop") / "bank" / "questions.yaml").write_text("questions:\n  - prompt: a: b: c\n")
    report = do_import(db, codebase.repo_dir("tinyshop"))
    assert report.errors and report.questions_retired == 0
    assert db.scalar(select(Item.id).where(Item.repo_id == repo.id, Item.retired.is_(True))) is None


def test_a_finished_codebase_session_says_which_codebase_so_keep_going_continues_it(db, code):
    """Its end screen's Keep going starts the next batch of the same codebase, not a daily session."""
    from swe_tutor.engine import codebase_prep

    repo, _ = imported(db, code)
    s = sess.end(db, codebase.start_session(db, repo))
    assert s.summary["repo"] == {"slug": repo.slug, "name": repo.name, "prep": False}
    prep = codebase_prep.start_prep(db, repo)
    assert sess.end(db, prep).summary["repo"]["prep"] is True
    daily = sess.end(db, sess.start_daily(db))
    assert "repo" not in daily.summary


def test_a_study_session_teaches_up_to_four_topics_topping_up_with_the_concepts_it_uses(db, code, monkeypatch):
    """A chain of prerequisites often has only one topic open at a time: the session doesn't stop
    there, the other open concepts the codebase relies on fill it, after the path's."""
    from swe_tutor.engine import frontier

    repo, _ = imported(db, code)
    graph = load_graph(db)
    concepts = codebase.concept_topics(graph, repo)
    for t in concepts:  # their groundwork known, so the concepts themselves are open
        for a in graph.ancestors(t):
            if a not in concepts:
                mastery.infer_known(db, a, graph.topics[a].target_level)
    db.flush()
    edges = mastery.topic_edges(db)
    open_concepts = [t for t in concepts if t in {f.topic_id for f in frontier.compute_frontier(graph, edges)}]
    assert len(open_concepts) >= 2
    one = open_concepts[0]
    monkeypatch.setattr(frontier, "path_to", lambda *_: {one: 1})  # only one topic on the way, open
    taught = list(dict.fromkeys(st["topic_id"] for st in codebase.plan_session(db, graph, repo)))
    assert taught[0] == one  # the way to its first topic comes first
    assert taught == open_concepts[: codebase.CONCEPT_TOPICS]  # then the other open concepts it uses
    assert codebase.CONCEPT_TOPICS == codebase.SESSION_TOPICS == 4
