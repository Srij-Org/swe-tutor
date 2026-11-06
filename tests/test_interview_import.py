"""Importing interview profiles written outside the app (engine/interview_import.py): no API calls."""

import textwrap
from pathlib import Path

import pytest
from sqlalchemy import select

from swe_tutor.db.models import Item, JobApplication
from swe_tutor.engine import interview, interview_import

PROFILE = textwrap.dedent('''
    company: Acme AI
    role: Backend Engineer
    inbox_file: acme-backend.md
    profile:
      summary: A coding screen, then two coding rounds and a system design round.
      level: graduate
      rounds:
        - {type: coding, count: 2, minutes: 45, format: {can_run_code: true, ai_allowed: false, editor: CoderPad}}
        - {type: system design, count: 1, minutes: 45}
        - {type: behavioural, count: 1, minutes: 30}
      focus:
        - {topic_id: dsa-arrays-hashing, round: coding, why: Most reported problems use hash maps}
        - {topic_id: db-indexes, round: knowledge, why: The posting asks for Postgres}
      bar: {coding: "Optimal solution with complexity stated, tested aloud"}
      reported:
        - {round: coding, title: Two Sum, leetcode_slug: two-sum, url: "https://leetcode.com/problems/two-sum/",
           source_title: A candidate's write-up, source_url: "https://example.test/acme", reported_on: 2026-09}
      sources:
        - {title: Acme engineering blog, url: "https://example.test/blog", accessed: 2026-11-05}
    proposals:
      - track_id: ai-eng
        id: ai-structured-outputs
        name: Structured outputs from LLMs
        summary: Getting JSON that fits a schema out of a model, and checking it.
        prereq_ids: [ai-llm-apis]
        key_terms: [JSON schema, constrained decoding]
        target_level: 2
        rationale: The posting asks for it
        round: knowledge
    questions:
      - import_key: acme-k1
        round: knowledge
        topic_id: db-indexes
        kind: short
        prompt: Why can an index make a query on `orders.customer_id` faster, and what does it cost on writes?
        reference_answer: An index keeps the column sorted (a B-tree), so lookups are O(log n) instead of a scan; every insert or update must also update the index.
        explanation: Indexes trade write cost and space for read speed.
        interview:
          provenance: style
          minutes: 4
          points:
            - {point: Lookups use the sorted index instead of scanning the table, dimension: accuracy, topic_id: db-indexes, tier: 1}
            - {point: Writes must also update the index, dimension: tradeoffs, topic_id: db-indexes, tier: 2}
            - {point: Mentions selectivity or when the planner skips the index, dimension: depth, topic_id: db-query-planning, tier: 3}
          follow_ups:
            - question: When would Postgres ignore that index?
              answer: When the predicate matches a large share of rows, a sequential scan is cheaper.
              points: [{point: Low selectivity makes a scan cheaper, dimension: depth, topic_id: db-query-planning, tier: 2}]
      - import_key: acme-k2
        round: knowledge
        topic_id: db-indexes
        kind: mcq
        prompt: Which query can use a B-tree index on `(last_name, first_name)`?
        choices: ["WHERE last_name = 'Lee'", "WHERE first_name = 'Ana'", "WHERE first_name LIKE '%na'"]
        answer_index: 0
        reference_answer: The leftmost column of a composite index can be used on its own.
        explanation: A composite index is sorted by its first column first.
        interview: {provenance: general}
      - import_key: acme-c1
        round: coding
        topic_id: dsa-arrays-hashing
        kind: code
        prompt: Return the indices of the two numbers in `nums` that add up to `target`.
        starter_code: "def two_sum(nums, target):\\n    pass\\n"
        reference_answer: |
          def two_sum(nums, target):
              seen = {}
              for i, n in enumerate(nums):
                  if target - n in seen:
                      return [seen[target - n], i]
                  seen[n] = i
        tests: |
          from solution import *
          def test_pairs():
              assert two_sum([2, 7, 11, 15], 9) == [0, 1]
              assert two_sum([3, 2, 4], 6) == [1, 2]
        explanation: One pass with a hash map of values seen so far.
        interview:
          provenance: reported
          source: {title: A candidate's write-up, url: "https://example.test/acme", reported_on: 2026-09}
          example_tests: |
            from solution import *
            def test_example():
                assert two_sum([2, 7, 11, 15], 9) == [0, 1]
          points:
            - {point: States the brute force then the hash map idea before coding, dimension: approach, tier: 1}
            - {point: O(n) time and space, dimension: complexity, topic_id: dsa-complexity, tier: 1}
      - import_key: acme-c2
        round: coding
        topic_id: dsa-arrays-hashing
        kind: linkout
        prompt: Solve it on LeetCode, then paste your solution.
        interview:
          provenance: reported
          source: {title: A candidate's write-up, url: "https://example.test/acme"}
          linkout: {title: Group Anagrams, url: "https://leetcode.com/problems/group-anagrams/"}
          points: [{point: Uses a canonical key per word, dimension: correctness, tier: 1}]
      - import_key: acme-broken
        round: coding
        topic_id: dsa-arrays-hashing
        kind: code
        prompt: Return the sum of a list.
        reference_answer: "def total(xs):\\n    return 0\\n"
        tests: "from solution import *\\ndef test_t():\\n    assert total([1, 2]) == 3\\n"
''')


@pytest.fixture
def folders(tmp_path) -> tuple[Path, Path]:
    profiles, inbox = tmp_path / "interviews" / "profiles", tmp_path / "interviews" / "inbox"
    profiles.mkdir(parents=True)
    inbox.mkdir(parents=True)
    (inbox / "acme-backend.md").write_text("Acme AI - Backend Engineer\n\nPython, Postgres, queues.")
    (profiles / "acme-ai-backend.yaml").write_text(PROFILE)
    return profiles, inbox


@pytest.fixture
def no_model_calls(monkeypatch):
    from swe_tutor.llm.client import llm

    def refuse(*_a, **_k):
        raise AssertionError("an import must not call Claude")

    for name in ("text", "structured", "stream"):
        monkeypatch.setattr(llm, name, refuse)


def test_a_profile_file_becomes_a_ready_application(db, graph, folders, no_model_calls):
    profiles, inbox = folders
    report = interview_import.import_profiles(db, graph, profiles, inbox)
    assert report.created == ["acme-ai-backend"] and report.questions_added == 4
    assert [str(e) for e in report.errors] == [
        "acme-ai-backend.yaml: questions[acme-broken]: failed the code checks: the reference solution must pass its tests"]
    assert any("behavioural" in str(w) for w in report.warnings)

    app = db.scalars(select(JobApplication)).one()
    assert app.source == "imported" and app.reviewed_at is not None and app.status == "active"
    assert app.job_description.startswith("Acme AI - Backend Engineer")
    assert [r["type"] for r in app.profile["rounds"]] == ["coding", "design"]
    assert app.profile["proposals"][0]["id"] == "ai-structured-outputs"
    assert interview.active(db) == [app]

    items = {i.data["import_key"]: i for i in db.scalars(select(Item).where(Item.application_id == app.id))}
    assert set(items) == {"acme-k1", "acme-k2", "acme-c1", "acme-c2"}
    k1 = items["acme-k1"]
    assert (k1.level, k1.model) == (2, "claude-code")
    assert k1.data["rubric"][0].startswith("Lookups use")
    assert k1.data["interview"]["follow_ups"][0]["points"][0]["topic_id"] == "db-query-planning"
    assert items["acme-c1"].level == 3 and items["acme-c1"].data["interview"]["provenance"] == "reported"
    link = items["acme-c2"]
    assert link.kind == "linkout" and link.data["interview"]["linkout"]["slug"] == "group-anagrams"
    assert "Group Anagrams" in link.prompt and not link.data["tests"]  # a pointer, never the statement
    mcq = items["acme-k2"]
    assert mcq.data["choices"][mcq.data["answer_index"]] == "WHERE last_name = 'Lee'"  # shuffled, key kept


def test_importing_again_changes_nothing_and_a_changed_file_updates(db, graph, folders, no_model_calls):
    profiles, inbox = folders
    interview_import.import_profiles(db, graph, profiles, inbox)
    again = interview_import.import_profiles(db, graph, profiles, inbox)
    assert again.unchanged == ["acme-ai-backend"] and again.questions_added == 0
    assert db.scalars(select(Item).where(Item.application_id.is_not(None))).all().__len__() == 4

    path = profiles / "acme-ai-backend.yaml"
    path.write_text(PROFILE.replace("role: Backend Engineer", "role: Platform Engineer"))
    changed = interview_import.import_profiles(db, graph, profiles, inbox)
    assert changed.updated == ["acme-ai-backend"]
    assert db.scalars(select(JobApplication)).one().role == "Platform Engineer"


def test_a_profile_edited_in_the_app_keeps_its_edits(db, graph, folders, no_model_calls):
    profiles, inbox = folders
    interview_import.import_profiles(db, graph, profiles, inbox)
    app = db.scalars(select(JobApplication)).one()
    app.state = {**app.state, "edited_in_app": True}
    app.profile = {**app.profile, "summary": "My own notes"}
    (profiles / "acme-ai-backend.yaml").write_text(PROFILE.replace("level: graduate", "level: junior"))
    report = interview_import.import_profiles(db, graph, profiles, inbox)
    assert report.conflicts == ["acme-ai-backend"]
    assert app.profile["summary"] == "My own notes"


def test_bad_files_are_reported_by_file_and_field(db, graph, folders, no_model_calls):
    profiles, inbox = folders
    (profiles / "broken.yaml").write_text("company: [unclosed")
    (profiles / "no-role.yaml").write_text("company: Beta\n")
    (profiles / "beta.yaml").write_text(textwrap.dedent('''
        company: Beta
        role: ML Engineer
        questions:
          - {import_key: b1, round: behavioural, topic_id: db-indexes, kind: short, prompt: Tell me about a time}
          - {import_key: b2, round: knowledge, topic_id: nope, kind: short, prompt: x}
          - {import_key: b3, round: coding, topic_id: dsa-arrays-hashing, kind: linkout, prompt: x,
             interview: {linkout: {title: Copy, url: "https://example.test/copied"}}}
    '''))
    report = interview_import.import_profiles(db, graph, profiles, inbox)
    errors = [str(e) for e in report.errors]
    assert any(e.startswith("broken.yaml: file: isn't valid YAML") for e in errors)
    assert "no-role.yaml: company/role: both are needed" in errors
    assert any(e.startswith("beta.yaml: questions[b1]: round must be one of") for e in errors)
    assert "beta.yaml: questions[b2]: unknown topic_id 'nope'" in errors
    assert any(e.startswith("beta.yaml: questions[b3]: a linkout needs") for e in errors)
    assert set(report.created) == {"acme-ai-backend", "beta"}


def test_check_validates_without_touching_the_database(folders, no_model_calls, capsys):
    profiles, inbox = folders
    code = interview_import.main(["--check", str(profiles)])
    out = capsys.readouterr().out
    assert code == 1 and "ERROR   acme-ai-backend.yaml: questions[acme-broken]" in out
    assert "1 profiles, 4 questions pass" in out


def test_approving_a_missing_skill_adds_a_learner_topic(db, graph, folders, no_model_calls):
    from swe_tutor.config import get_settings
    from swe_tutor.engine.graph import load_graph

    profiles, inbox = folders
    interview_import.import_profiles(db, graph, profiles, inbox)
    app = db.scalars(select(JobApplication)).one()
    added = interview.decide_proposals(db, app, ["ai-structured-outputs"], [])
    assert added == ["ai-structured-outputs"]
    assert "ai-structured-outputs" in load_graph(db).topics
    path = get_settings().added_topics_path
    assert path.exists() and "Interview prep: Acme AI" in path.read_text()
    assert app.profile["proposals"][0]["status"] == "added"
    assert "ai-structured-outputs" in interview.focus_topics(app)
    # the repo's own curriculum isn't touched
    assert "ai-structured-outputs" not in (get_settings().curriculum_dir / "custom" / "added-topics.yaml").read_text()


def test_approving_a_skill_another_application_already_added(db, graph, folders, no_model_calls):
    from swe_tutor.config import get_settings

    profiles, inbox = folders
    interview_import.import_profiles(db, graph, profiles, inbox)
    first = db.scalars(select(JobApplication)).one()
    interview.decide_proposals(db, first, ["ai-structured-outputs"], [])
    proposal = dict(first.profile["proposals"][0], status="pending")
    second = JobApplication(company="Beta", role="AI Engineer", profile={"proposals": [proposal], "focus": []},
                            state={}, debriefs=[])
    db.add(second)
    db.flush()
    # the topic exists now: approving it again puts it in this application's focus, and adds nothing twice
    assert interview.decide_proposals(db, second, ["ai-structured-outputs"], []) == ["ai-structured-outputs"]
    assert second.profile["proposals"][0]["status"] == "added"
    assert "ai-structured-outputs" in interview.focus_topics(second)
    assert get_settings().added_topics_path.read_text().count("id: ai-structured-outputs") == 1


def test_the_import_endpoint_reads_the_data_folder(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    d = get_settings().interviews_dir
    (d / "profiles").mkdir(parents=True)
    (d / "inbox").mkdir()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        assert c.post("/api/interviews/import").json()["created"] == []
        (d / "profiles" / "acme-ai-backend.yaml").write_text(PROFILE)
        r = c.post("/api/interviews/import").json()
        assert r["created"] == ["acme-ai-backend"] and r["questions_added"] == 4
        assert c.get("/api/interviews").json()["applications"][0]["source"] == "imported"
    get_settings.cache_clear()


def test_the_app_imports_profiles_when_it_starts(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    d = get_settings().interviews_dir
    (d / "profiles").mkdir(parents=True)
    (d / "profiles" / "acme-ai-backend.yaml").write_text(PROFILE)
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        apps = c.get("/api/interviews").json()["applications"]
        assert [a["slug"] for a in apps] == ["acme-ai-backend"]
    get_settings.cache_clear()
