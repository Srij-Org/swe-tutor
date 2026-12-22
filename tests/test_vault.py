import frontmatter
import pytest

from swe_tutor.engine import mastery
from swe_tutor.vault import notes
from swe_tutor.vault.writer import MY_NOTES_HEADING, Vault, extract_section, merge_blocks

SE = "Software engineering"  # software engineering's folder in the vault


@pytest.fixture
def vault(tmp_path, monkeypatch):
    v = Vault(tmp_path / "SWE Brain")
    v.ensure()
    monkeypatch.setattr(notes, "get_vault", lambda: v)
    return v


def test_merge_blocks_only_touches_named_blocks():
    text = "intro\n<!-- tutor:start a -->\nold\n<!-- tutor:end a -->\nmine\n<!-- tutor:start b -->\nkeep\n<!-- tutor:end b -->\n"
    out = merge_blocks(text, {"a": "new"})
    assert "new" in out and "old" not in out
    assert "intro" in out and "mine" in out and "keep" in out


def test_extract_section_stops_at_next_heading():
    body = "## A\none\n## My notes\nhello\nworld\n## Later\nx"
    assert extract_section(body, "## My notes") == "hello\nworld"


def test_topic_note_round_trip_preserves_user_content(db, graph, vault):
    notes.write_topic_note(db, graph, "py-loops", vault)
    path = vault.path(notes.topic_rel(graph.topics["py-loops"]))
    assert path.exists()

    # The learner edits: adds notes, an extra section, and a frontmatter key.
    post = frontmatter.load(path)
    post.content = post.content.replace(
        notes.MY_NOTES_PLACEHOLDER, "for loops iterate over any iterable, not just ranges"
    ) + "\n## Extra\nmy own section\n"
    post["my_key"] = "keep me"
    path.write_text(frontmatter.dumps(post))

    # The tutor records progress and rewrites the note.
    mastery.infer_known(db, "py-loops", 2)
    notes.write_topic_note(db, graph, "py-loops", vault)

    post = frontmatter.load(path)
    assert "for loops iterate over any iterable" in post.content
    assert "my own section" in post.content
    assert post["my_key"] == "keep me"
    assert post["edge"] == 2
    assert "[[Conditionals]]" in post["prerequisites"]
    assert vault.read_section(notes.topic_rel(graph.topics["py-loops"]), MY_NOTES_HEADING).startswith("for loops")


def test_placeholder_notes_read_as_empty(db, graph, vault):
    notes.write_topic_note(db, graph, "py-loops", vault)
    assert notes.read_my_notes(graph.topics["py-loops"], vault) == ""


def test_sync_all_writes_everything_and_commits(db, vault):
    result = notes.sync_all(db)
    assert result["topics"] == len(list(vault.path(f"{SE}/Topics").glob("*.md")))
    assert vault.path(f"{SE}/00 Dashboard.md").exists()
    assert (vault.root / ".git").exists()
    # A second sync with no changes makes no new commit.
    assert vault.commit("noop") is False


# ---------------------------------------------------------------- v2 notes: lessons, concepts, chats


V2_NOTE = """---
tutor_id: py-loops
mastery:
  L1: 0.5
tags:
- swe-tutor
- track/python
- my-own-tag
tutor_version: 2
---

# Loops

<!-- tutor:start overview -->
old overview
<!-- tutor:end overview -->

## Lessons
<!-- tutor:start lessons -->
- old lesson link
<!-- tutor:end lessons -->

## Questions answered
<!-- tutor:start questions -->
old
<!-- tutor:end questions -->

## Tutor Q&A
<!-- tutor:start tutor_qa -->
x
<!-- tutor:end tutor_qa -->

## My notes
loops are just repeated blocks

## Loop gotchas
off-by-one with range()
"""


def test_old_layout_is_rebuilt_once_keeping_everything_the_learner_wrote(db, graph, vault):
    path = vault.path(notes.topic_rel(graph.topics["py-loops"]))
    path.parent.mkdir(parents=True)
    path.write_text(V2_NOTE)
    notes.write_topic_note(db, graph, "py-loops", vault)
    text = path.read_text()
    for gone in ("old overview", "## Questions answered", "## Tutor Q&A", "## Lessons", "old lesson link"):
        assert gone not in text
    assert "<!-- tutor:start topic -->" in text and "**Builds on:**" in text
    assert text.index("## My notes") < text.index("loops are just repeated blocks") < text.index("## Loop gotchas")
    assert "off-by-one with range()" in text
    post = frontmatter.load(path)
    from swe_tutor.vault.writer import VAULT_VERSION

    assert post["tutor_version"] == VAULT_VERSION and "mastery" not in post
    assert "my-own-tag" in post["tags"] and "status/not-started" in post["tags"]
    # Rebuilt once: from now on only the tutor block changes.
    path.write_text(text.replace("## Loop gotchas", "## Loop gotchas (edited)"))
    notes.write_topic_note(db, graph, "py-loops", vault)
    assert "## Loop gotchas (edited)" in path.read_text()


def test_rebuild_keeps_stray_text_and_ignores_headings_in_code():
    from swe_tutor.vault.writer import block, rebuild

    old = ("# Title\nmy intro line\n\n## Resources\n" + block("resources", "- x") + "\nmy comment on resources\n\n"
           "## My notes\n```python\n## not a heading\n```\n")
    fresh = "# Title\n\n" + block("topic", "new") + "\n\n## My notes\n" + notes.MY_NOTES_PLACEHOLDER + "\n"
    out = rebuild(old, fresh)
    assert "new" in out and "- x" not in out
    assert "## not a heading" in out and notes.MY_NOTES_PLACEHOLDER not in out
    assert "my intro line" in out and "my comment on resources" in out


def test_topic_note_is_a_self_test_with_folded_answers(db, graph, vault):
    from swe_tutor.db.models import Attempt, ChatMessage, Item

    item = Item(topic_id="py-functions", level=3, kind="code", prompt="Write `double(n)`.",
                data={"tests": "t", "reference_answer": "def double(n):\n    return 2 * n\n", "explanation": "x2"})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context="practice", response={"code": "def double(n):\n    return n + n\n"},
                   score=1.0, feedback={"verdict": "correct", "passed": 2, "total": 2}))
    db.add(ChatMessage(thread=f"item:{item.id}", role="user", content="Give me a hint."))
    db.add(ChatMessage(thread=f"item:{item.id}", role="assistant", content="What does multiplying by 2 mean?"))
    db.add(ChatMessage(thread="topic:py-functions", role="user", content="Why use functions at all?"))
    db.add(ChatMessage(thread="topic:py-functions", role="assistant", content="To name and reuse behaviour."))
    db.flush()
    notes.write_topic_note(db, graph, "py-functions", vault)
    text = vault.path(notes.topic_rel(graph.topics["py-functions"])).read_text()
    assert "## Practice questions" in text and "**✅ Right** · L3 Apply" in text
    assert "Write `double(n)`." in text  # the question is visible...
    assert "> [!success]- Answer" in text and ">     return 2 * n" in text  # ...the answer is folded
    # Right now: your old answer and the hint chat are history, not something to re-test on.
    assert "Your answer" not in text and "Tutor conversation" not in text
    assert "> [!question]- Why use functions at all?" in text and "To name and reuse behaviour." in text


def test_mcq_self_test_shows_choices_and_the_right_one_folded(db, graph, vault):
    from swe_tutor.db.models import Attempt, Item

    item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="Which loop?",
                data={"choices": ["for", "goto"], "answer_index": 0, "explanation": "Python has no goto."})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context="practice", response={"choice": 1}, confidence=4, score=0.0,
                   feedback={"verdict": "incorrect"}))
    db.flush()
    notes.write_topic_note(db, graph, "py-loops", vault)
    text = vault.path(notes.topic_rel(graph.topics["py-loops"])).read_text()
    assert "**❌ Wrong** · L1 Recall" in text and "⚠️ you were sure" in text
    assert "A. for\nB. goto" in text
    assert "> [!failure]- Your answer\n> **B.** goto" in text
    assert "> [!success]- Answer\n> **A.** for" in text and "> **Why:** Python has no goto." in text


def test_dont_know_is_labelled_readably(db, graph, vault):
    from swe_tutor.db.models import Attempt, Item

    item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="Q", data={"choices": ["a", "b"], "answer_index": 0})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context="diagnostic", dont_know=True, score=0.0, feedback={"verdict": "dont_know"}))
    db.flush()
    notes.write_topic_note(db, graph, "py-loops", vault)
    text = vault.path(notes.topic_rel(graph.topics["py-loops"])).read_text()
    assert "didn't know yet" in text and "dont_know" not in text


def test_lesson_note_is_written_and_linked(db, graph, vault):
    from swe_tutor.db.models import Lesson, StudySession

    db.add(StudySession(kind="daily", state={"history": [{"type": "lesson", "topic_id": "py-loops", "level": 2}]}))
    lesson = Lesson(topic_id="py-loops", level=2, style="worked", content={
        "title": "How loops work", "hook": "h", "explanation_md": "Loops repeat.",
        "worked_example": {"problem": "p", "steps": [{"step": "s1", "why_prompt": "Why `range`?", "why_answer": "Counts."}],
                           "final_answer": "done"},
        "faded_example": {"problem": "fp", "partial_solution": "____", "solution": "answer"},
        "key_takeaways": ["k"], "common_mistakes": ["m"]})
    db.add(lesson)
    db.flush()
    notes.write_lesson_note(db, graph, lesson, vault)
    notes.write_topic_note(db, graph, "py-loops", vault)
    lesson_text = vault.path(f"{SE}/Lessons/Loops (L2).md").read_text()
    assert "> [!summary] Key takeaways\n> - k" in lesson_text
    assert "> [!question]- Why `range`?\n> Counts." in lesson_text
    assert "> [!success]- Solution" in lesson_text and "**[[Loops]]**" in lesson_text
    topic_text = vault.path(notes.topic_rel(graph.topics["py-loops"])).read_text()
    assert "[[Loops (L2)|L2 Explain: How loops work]]" in topic_text


def test_study_log_lists_each_lesson_once(db, graph):
    from swe_tutor.db.models import StudySession

    step = {"type": "lesson", "topic_id": "py-loops", "level": 1}  # a lesson studied part by part
    s = StudySession(kind="daily", state={"history": [step, step, {**step, "level": 2}, step]})
    db.add(s)
    db.flush()
    text = notes._session_section(db, graph, s)[0]
    assert "- **Lessons:** [[Loops (L1)]], [[Loops (L2)]]\n" in text + "\n"


def test_concept_notes_link_topics_across_tracks(db, graph, vault):
    n = notes.write_concept_notes(db, graph, None, vault)
    assert n >= 80
    caching = vault.path(f"{SE}/Concepts/Caching.md").read_text()
    assert "[[Caching with Redis]]" in caching and "[[Memory hierarchy and latency]]" in caching
    assert "status/not-started" in caching
    notes.write_topic_note(db, graph, "db-caching", vault)
    topic = frontmatter.load(vault.path(notes.topic_rel(graph.topics["db-caching"])))
    assert "[[Caching]]" in topic["concepts"] and "[[Caching]]" in topic.content


def test_topic_and_track_notes_size_their_graph_nodes(db, graph, vault):
    notes.write_topic_note(db, graph, "py-functions", vault)
    meta = frontmatter.load(vault.path(notes.topic_rel(graph.topics["py-functions"])))
    unlocks = len(graph.dependents["py-functions"])
    assert meta["unlocks"] == unlocks > 6  # many topics build on functions: one of the biggest nodes
    assert meta["graph_size"] == notes.topic_graph_size(unlocks) == notes.topic_graph_size(6) > notes.topic_graph_size(0)
    track = graph.topics["py-functions"].track_id
    notes.write_track_note(db, graph, track, {}, vault)
    assert frontmatter.load(vault.path(notes.track_rel(graph.tracks[track])))["graph_size"] == notes.TRACK_GRAPH_SIZE


def test_concept_status_follows_topic_progress(db, graph, vault):
    from swe_tutor.engine import mastery

    for t in ["py-running-code", "py-expressions", "py-conditionals"]:
        mastery.infer_known(db, t, 3)
    notes.write_concept_notes(db, graph, {"py-conditionals"}, vault)
    assert "status/learning" in vault.path(f"{SE}/Concepts/Control flow.md").read_text()


def test_obsidian_setup_merges_with_your_settings_once(vault):
    import json

    from swe_tutor.vault import obsidian

    root = vault.root
    (root / obsidian.VERSION_FILE).unlink()  # as in a vault set up by an older tutor
    cfg = root / ".obsidian"
    (cfg / "graph.json").write_text(json.dumps({"showTags": True, "colorGroups": [
        {"query": "path:Mine", "color": {"a": 1, "rgb": 1}}, {"query": "tag:#status/done", "color": {"a": 1, "rgb": 2}}]}))
    old_group = {"type": "group", "ctime": 1, "title": "SWE Tutor", "items": []}  # from before the rename
    (cfg / "bookmarks.json").write_text(json.dumps({"items": [old_group, {"type": "file", "ctime": 1, "path": "My note.md"}]}))
    (cfg / "appearance.json").write_text(json.dumps({"enabledCssSnippets": ["mine"], "theme": "obsidian"}))
    (cfg / "app.json").write_text(json.dumps({"readableLineLength": True, "openBehavior": "file:00 Dashboard.md"}))
    assert obsidian.setup(root)
    # The views and a bookmark group for each subject, written as your subjects change (each has its own folder).
    two = [(SE, "Software engineering"), ("Psychology", "Psychology")]
    assert obsidian.setup_subjects(root, two)
    assert not obsidian.setup_subjects(root, two)

    graph = json.loads((cfg / "graph.json").read_text())  # opens on the first subject's map
    assert graph["showTags"] is False and graph["search"] == f'path:"{SE}/" {obsidian.NOT_THE_MAP}' and graph["hideUnresolved"]
    queries = [g["query"] for g in graph["colorGroups"]]
    assert queries[0] == "path:Tracks" and queries[-1] == "path:Mine" and queries.count("tag:#status/done") == 1

    items = json.loads((cfg / "bookmarks.json").read_text())["items"]
    group, mine = items  # the old group replaced, not kept beside the new one
    assert group["title"] == "Personal Tutor" and mine["path"] == "My note.md"
    assert [b["title"] for b in group["items"] if b["type"] == "graph"] == [obsidian.EVERYTHING]
    assert [b["path"] for b in group["items"] if b["type"] == "file"] == ["00 Home.md"]
    subjects = [b for b in group["items"] if b["type"] == "group"]
    assert [b["title"] for b in subjects] == ["Software engineering", "Psychology"]
    assert {b["path"] for b in subjects[1]["items"] if b["type"] == "file"} == {
        f"Psychology/{p}" for p, _ in obsidian.BOOKMARKED_NOTES}
    psych_graphs = [b for b in subjects[1]["items"] if b["type"] == "graph"]  # each subject's views, in its folder
    assert [b["title"] for b in psych_graphs] == list(obsidian.VIEWS)
    assert all(b["options"]["search"].startswith('path:"Psychology/" ') for b in psych_graphs)
    assert json.loads((cfg / "daily-notes.json").read_text())["folder"] == f"{SE}/Sessions"

    appearance = json.loads((cfg / "appearance.json").read_text())
    assert appearance["enabledCssSnippets"] == ["mine", "swe-tutor-graph", "swe-tutor-notes"]
    assert appearance["theme"] == "obsidian"
    assert ".graph-view.color-line" in (cfg / "snippets" / "swe-tutor-graph.css").read_text()
    assert ".swe-topic .inline-title" in (cfg / "snippets" / "swe-tutor-notes.css").read_text()
    # The vault opens on Home (it was the dashboard, before subjects had folders), unless you'd chosen a file.
    assert json.loads((cfg / "app.json").read_text()) == {"readableLineLength": True, "openBehavior": "file:00 Home.md"}

    # Applied once: your later tweaks stay.
    (cfg / "graph.json").write_text(json.dumps({"search": "my filter"}))
    assert not obsidian.setup(root) and not obsidian.setup_subjects(root, two)
    assert json.loads((cfg / "graph.json").read_text()) == {"search": "my filter"}


def test_setup_obsidian_writes_the_views_for_the_subjects_shown(db, graph, vault):
    import json

    notes.setup_obsidian(db, graph, vault)  # on start, and with the Home note
    options = json.loads(vault.path(".obsidian/graph.json").read_text())
    assert options["search"].startswith(f'path:"{SE}/" ')


def test_each_subject_has_its_own_graph_views():
    from swe_tutor.vault import obsidian

    one = obsidian.views([(SE, "Software engineering")])
    assert [name for name, _, _ in one] == [*obsidian.VIEWS, obsidian.EVERYTHING]  # one subject: plain names
    two = obsidian.views([(SE, "Software engineering"), ("Psychology", "Psychology")])
    assert len(two) == 2 * len(obsidian.VIEWS) + 1 and two[-1][0] == obsidian.EVERYTHING
    name, kind, options = two[len(obsidian.VIEWS) + 1]  # Psychology's "What I know"
    assert name == "🧠 What I know · Psychology" and kind == "🧠 What I know"
    # An OR is grouped, so the folder scopes both sides of it.
    assert options["search"] == 'path:"Psychology/" (path:Tracks OR (path:Topics -tag:#status/not-started))'
    assert "path:" not in two[-1][2]["search"]  # Everything spans the subjects


def test_obsidian_setup_never_clobbers_unreadable_settings(tmp_path):
    from swe_tutor.vault import obsidian

    cfg = tmp_path / ".obsidian"
    cfg.mkdir()
    (cfg / "graph.json").write_text("{not json")
    obsidian.setup(tmp_path)
    assert (cfg / "graph.json").read_text() == "{not json"


def test_curriculum_canvas_is_a_tidy_map(db, graph, vault):
    import json

    mastery.infer_known(db, "py-running-code", 3)
    notes.write_curriculum_canvas(db, graph, vault)
    canvas = json.loads(vault.path(f"{SE}/{notes.CANVAS_REL}").read_text())
    nodes = {n["id"]: n for n in canvas["nodes"]}
    groups = [n for n in canvas["nodes"] if n["type"] == "group"]
    topics = [n for n in canvas["nodes"] if n["id"].startswith("topic-")]
    assert len(groups) == len(graph.tracks) and len(topics) == len(graph.topics)
    done = nodes["topic-py-running-code"]
    assert done["color"] == "4" and "[[Running Python code]]" in done["text"]
    assert "color" not in nodes["topic-py-classes"]  # not started: neutral
    for e in canvas["edges"]:  # prerequisites point left to right, inside one track
        a, b = nodes[e["fromNode"]], nodes[e["toNode"]]
        assert a["x"] < b["x"]
        assert graph.topics[e["fromNode"][6:]].track_id == graph.topics[e["toNode"][6:]].track_id
    for t in topics:  # every topic card sits inside its track's box
        g = nodes[f"track-{graph.topics[t['id'][6:]].track_id}"]
        assert g["x"] <= t["x"] and t["x"] + t["width"] <= g["x"] + g["width"]
        assert g["y"] <= t["y"] and t["y"] + t["height"] <= g["y"] + g["height"]
    for a in groups:  # track boxes don't overlap
        for b in groups:
            if a is not b:
                apart = (a["x"] + a["width"] <= b["x"] or b["x"] + b["width"] <= a["x"]
                         or a["y"] + a["height"] <= b["y"] or b["y"] + b["height"] <= a["y"])
                assert apart, (a["id"], b["id"])


def test_no_links_to_notes_that_dont_exist(db, graph, vault):
    from swe_tutor.db.models import Lesson, StudySession

    # A lesson written ahead of time but not studied yet, and a session with nothing in it.
    db.add(Lesson(topic_id="py-loops", level=1, style="worked", content={"title": "Ahead"}))
    db.add(StudySession(kind="daily", state={"history": []}))
    db.flush()
    notes.sync_all(db, commit=False)
    import re

    names = {p.stem for p in vault.root.rglob("*.md")} | {p.relative_to(vault.root).with_suffix("").as_posix()
                                                         for p in vault.root.rglob("*.md")}
    names |= {p.relative_to(vault.root).as_posix() for ext in ("base", "canvas", "svg") for p in vault.root.rglob(f"*.{ext}")}
    for path in vault.root.rglob("*.md"):
        post = frontmatter.load(path)  # as Obsidian reads it (YAML unescaped)
        for link in re.findall(r"\[\[([^\]]+)\]\]", post.content + " " + str(post.metadata)):
            target = link.split("|")[0].split("#")[0].rstrip("\\")
            assert target in names, f"{path.name} links to missing {target}"


def test_sync_all_marks_the_vault_upgraded(db, vault):
    assert vault.needs_upgrade()
    result = notes.sync_all(db, commit=False)
    assert result["concepts"] >= 80 and not vault.needs_upgrade()
    assert len(list(vault.path(f"{SE}/Concepts").glob("*.md"))) == result["concepts"]


def _wikilinks_in_tables(text):
    import re

    return [link for line in text.splitlines() if line.startswith("|") for link in re.findall(r"\[\[[^\]]*\]\]", line)]


def test_tables_escape_aliased_links(db, graph, vault):
    notes.sync_all(db, commit=False)
    for rel in (f"{SE}/00 Dashboard.md",):
        links = _wikilinks_in_tables(vault.path(rel).read_text())
        assert links, rel
        for link in links:
            assert "|" not in link.replace("\\|", ""), f"unescaped pipe in a table in {rel}: {link}"
    assert f"[[{SE}/Tracks/Maths for ML\\|Maths for ML]]" in vault.path(f"{SE}/00 Dashboard.md").read_text()


def test_mistakes_log_puts_confident_errors_first_and_tracks_fixes(db, graph, vault):
    from datetime import timedelta

    from swe_tutor.db.models import Attempt, Item
    from swe_tutor.engine.scheduler import now_utc

    def mcq(topic, prompt):
        item = Item(topic_id=topic, level=1, kind="mcq", prompt=prompt, data={"choices": ["a", "b"], "answer_index": 0})
        db.add(item)
        db.flush()
        return item

    t0 = now_utc() - timedelta(days=2)
    unsure = mcq("py-loops", "Unsure question")
    sure = mcq("py-conditionals", "Sure question")
    fixed = mcq("py-functions", "Fixed question")
    db.add_all([
        Attempt(item_id=unsure.id, context="practice", response={"choice": 1}, confidence=1, score=0.0,
                feedback={"verdict": "incorrect", "misconceptions": ["loops run once"]}, created_at=t0),
        Attempt(item_id=sure.id, context="review", response={"choice": 1}, confidence=4, score=0.0,
                feedback={"verdict": "incorrect"}, created_at=t0),
        Attempt(item_id=fixed.id, context="practice", response={"choice": 1}, score=0.0, feedback={}, created_at=t0),
        Attempt(item_id=fixed.id, context="practice", response={"choice": 0}, score=1.0, feedback={},
                created_at=t0 + timedelta(days=1)),
    ])
    db.flush()
    notes.write_mistakes_note(db, graph, vault)
    text = vault.path(f"{SE}/Mistakes.md").read_text()
    assert "**2 to fix** · 1 you were sure about · 1 fixed" in text
    assert text.index("Sure question") < text.index("Unsure question") < text.index("## Fixed")
    assert "- loops run once ([[Loops]])" in text
    # Fixed ones are counted by topic; their questions stay on the topic notes.
    assert "Fixed question" not in text and "- [[Functions]]: 1" in text.split("## Fixed")[1]


def test_dashboard_is_an_overview(db, graph, vault):
    from swe_tutor.db.models import Attempt, Item, StudySession

    s = StudySession(kind="daily", state={"history": []})
    db.add(s)
    db.flush()
    item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="Q?", data={"choices": ["a", "b"], "answer_index": 0})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, session_id=s.id, context="practice", response={"choice": 1}, score=0.0, feedback={}))
    db.flush()
    notes.write_dashboard(db, graph, {}, vault)
    text = vault.path(f"{SE}/00 Dashboard.md").read_text()
    assert "| 🔥 Streak |" in text and "**1 day**" in text
    for section in ("## ▶️ Continue", "## ❌ Mistakes to revisit", "## 🧭 Up next", "## 🗺️ Tracks", "## 📅 Recent study"):
        assert section in text
    assert f"![[{SE}/Study.base#Continue]]" in text.split("## ▶️ Continue")[1].split("##")[0]
    assert "> [!info]- How this vault works" in text


def test_study_heatmap_is_a_calendar_lit_on_the_ember_ramp():
    from datetime import date, timedelta
    from xml.etree import ElementTree

    from swe_tutor.vault import heatmap

    today = date(2026, 12, 17)  # a Thursday
    minutes = {today: 150, today - timedelta(days=1): 45, today - timedelta(days=3): 10, date(2026, 1, 1): 600}
    root = ElementTree.fromstring(heatmap.svg(minutes, today))
    ns = "{http://www.w3.org/2000/svg}"
    cells = root.findall(f"{ns}rect")
    assert len(cells) == 7 * (heatmap.WEEKS - 1) + 4  # whole weeks, then Monday to today
    fills = [c.get("fill") for c in cells]
    assert fills[-1] == "#ff8a2b" and fills[-2] == "#a3290f" and fills[-4] == "#7a2410"  # 2 h+, 45 min, 10 min
    assert fills.count("none") == len(cells) - 3  # days without study are outlined only (and January is too early)
    assert not any(f in fills for f in ("#ffff00", "#facc15"))  # never yellow
    labels = [x.text for x in root.findall(f"{ns}text")]
    # Months label their first week; June's last days are too few for a label beside July's.
    assert labels == ["Mon", "Wed", "Fri", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    assert root.get("aria-label").endswith(": 205 min in all")  # January is outside the 26 weeks
    assert heatmap.colour(0) is None and heatmap.colour(29) == heatmap.colour(1) != heatmap.colour(30)


def test_dashboard_shows_the_study_heatmap(db, graph, vault):
    from swe_tutor.db.models import StudySession

    db.add(StudySession(kind="daily", state={"history": []}, active_seconds=50 * 60))  # today, in software engineering
    db.flush()
    notes.write_dashboard(db, graph, {}, vault)
    text = vault.path(f"{SE}/00 Dashboard.md").read_text()
    section = text.split("## 📅 Recent study")[1].split("##")[0]
    assert f"![[{SE}/{notes.HEATMAP_REL}]]" in section and "_50 min in the last 26 weeks, on 1 day_" in section
    assert 'fill="#a3290f"' in vault.path(f"{SE}/{notes.HEATMAP_REL}").read_text()


def test_study_time_counts_activity_not_a_session_left_open(db):
    from datetime import timedelta

    from swe_tutor.db.models import Attempt, Item, StudySession
    from swe_tutor.engine import stats
    from swe_tutor.engine.scheduler import now_utc

    start = now_utc() - timedelta(days=3)
    s = StudySession(kind="daily", state={}, started_at=start, ended_at=start + timedelta(days=3))
    item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="Q", data={})
    db.add_all([s, item])
    db.flush()
    db.add_all([Attempt(item_id=item.id, session_id=s.id, context="practice", response={}, score=1.0, feedback={},
                        created_at=start + timedelta(minutes=m)) for m in (5, 9, 12)])
    db.flush()
    # 5 + 4 + 3 minutes of answering, then the final gap to the (days later) end counts as at most 15.
    assert stats.session_minutes(db, s) == 12 + 15


def test_extended_graph_gets_the_views_as_states_merged_with_your_settings(tmp_path):
    import json

    from swe_tutor.vault import obsidian

    plugin = tmp_path / ".obsidian" / "plugins" / "extended-graph"
    plugin.mkdir(parents=True)
    (plugin / "data.json").write_text(json.dumps({
        "enableFeatures": {"graph": {"auto-enabled": False, "links": False, "tags": False}},
        "interactiveSettings": {"link": {"colors": [{"type": "mine", "color": "#ff0000"}], "noneType": "none",
                                         "enableByDefault": True},
                                "tag": {"excludeRegex": {"regex": "^mine$", "flags": ""}, "showOnGraph": True}},
        "shapeQueries": {"square": {"combinationLogic": "AND", "index": 1,
                                    "rules": [{"source": "tag", "property": "", "value": "x", "logic": "is"}]}},
        "states": [{"id": "default-vault", "name": "Default state"}], "startingStateID": "default-vault",
        "maxNodes": 20}))
    subjects = [(SE, "Software engineering")]
    assert obsidian.setup_extended_graph(tmp_path, subjects)
    data = json.loads((plugin / "data.json").read_text())
    graph = data["enableFeatures"]["graph"]
    assert all(graph[f] for f in ("auto-enabled", "links", "shapes", "icons", "tags", "properties", "elements-stats", "arrows"))
    assert all(data["enableFeatures"]["localgraph"][f] for f in ("links", "shapes", "icons", "arrows"))  # a note's own graph
    # Legends filter by status and track without drawing arcs; your own tag filter stays.
    tag, status = data["interactiveSettings"]["tag"], data["interactiveSettings"]["status"]
    assert tag["excludeRegex"]["regex"] == "^mine$" and tag["showOnGraph"] is False
    assert data["additionalProperties"]["status"]["graph"] and status["showOnGraph"] is False
    assert {c["type"]: c["color"] for c in status["colors"]} == obsidian.STATUS_COLOURS
    import re

    track_only = re.compile(obsidian.TRACK_TAGS_ONLY)  # matched tags are left out of the legend
    assert not track_only.search("track/python") and not track_only.search("#track/python")
    assert all(track_only.search(t) for t in ("swe-tutor", "status/learning", "needs-work", "concept"))
    # Iconic's icons in the node's colour, size from graph_size, arrows the way the curriculum runs.
    assert data["usePluginForIcon"] and data["usePluginForIconColor"] is False
    assert data["nodesSizeProperties"] == ["graph_size"] and data["invertArrows"]
    assert data["arrowScale"] > 1 and data["opaqueArrowsButKeepFading"]  # thin links' heads are specks
    assert {c["type"] for c in data["interactiveSettings"]["link"]["colors"]} == {*obsidian.LINK_COLOURS, "mine"}
    assert data["shapeQueries"]["hexagon"]["rules"][0]["value"] == "Tracks/"
    assert data["shapeQueries"]["square"]["rules"][0]["value"] == "x"  # your own shape rule stays
    ids = [s["id"] for s in data["states"]]
    assert ids[0] == "default-vault" and len(ids) == 1 + len(obsidian.VIEWS) + 1  # the views, and Everything
    assert data["startingStateID"] == obsidian._state_id("🗺️ Knowledge map") in ids
    knowledge_map = next(s for s in data["states"] if s["id"] == data["startingStateID"])
    assert set(knowledge_map["toggleTypes"]["link"]) == {"concepts", "topic", "none"}  # only structure links
    assert knowledge_map["engineOptions"]["search"] == f'path:"{SE}/" {obsidian.NOT_THE_MAP}'
    assert knowledge_map["engineOptions"]["showArrow"]
    assert data["maxNodes"] == obsidian.MAX_NODES  # the default of 20 would switch the plugin off
    assert data["collapseState"] is False and data["collapseLegend"] is False  # the state menu shows
    assert not obsidian.setup_extended_graph(tmp_path, subjects)  # once per version: your later tweaks stay
    # A subject added: its views join, the old ones are replaced, yours stay.
    assert obsidian.setup_extended_graph(tmp_path, [*subjects, ("Psychology", "Psychology")])
    names = [s["name"] for s in json.loads((plugin / "data.json").read_text())["states"]]
    assert names[0] == "Default state" and "🩹 Needs work · Psychology" in names and "🩹 Needs work" not in names
    assert len(names) == 1 + 2 * len(obsidian.VIEWS) + 1


def test_no_graph_bookmarks_when_extended_graph_has_states(tmp_path):
    import json

    from swe_tutor.vault import obsidian

    (tmp_path / ".obsidian" / "plugins" / "extended-graph").mkdir(parents=True)
    obsidian.setup(tmp_path)
    obsidian.setup_subjects(tmp_path, [(SE, "Software engineering")])
    group = json.loads((tmp_path / ".obsidian" / "bookmarks.json").read_text())["items"][0]
    assert {b["type"] for b in group["items"]} == {"file", "group"}


def test_a_learned_level_shows_as_confirmed_after_its_first_spaced_review(db, graph, vault):
    from datetime import timedelta

    from fsrs import Rating

    from swe_tutor.engine import scheduler

    for _ in range(2):
        mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(1.0, confidence=3))
    unit = scheduler.ensure_unit(db, "py-loops", 1)
    notes.write_topic_note(db, graph, "py-loops", vault)
    text = vault.path(notes.topic_rel(graph.topics["py-loops"])).read_text()
    assert "| ☑️ |" in text and "not yet confirmed: first spaced review L1 on" in text
    scheduler.review(db, unit, Rating.Good, scheduler.now_utc() + timedelta(days=3))
    notes.write_topic_note(db, graph, "py-loops", vault)
    notes.write_dashboard(db, graph, mastery.topic_edges(db), vault)
    assert "| ✅ |" in vault.path(notes.topic_rel(graph.topics["py-loops"])).read_text()
    assert "**1** confirmed · 0 awaiting review" in vault.path(f"{SE}/00 Dashboard.md").read_text()



# ---------------------------------------------------------------- lean notes and Bases


def _mcq_attempts(db, topic, prompt, scores, misconceptions=(), level=1, confidence=1):
    from datetime import timedelta

    from swe_tutor.db.models import Attempt, Item
    from swe_tutor.engine.scheduler import now_utc

    item = Item(topic_id=topic, level=level, kind="mcq", prompt=prompt, data={"choices": ["a", "b"], "answer_index": 0})
    db.add(item)
    db.flush()
    t0 = now_utc() - timedelta(days=len(scores))
    for i, score in enumerate(scores):
        db.add(Attempt(item_id=item.id, context="practice", response={"choice": 0 if score else 1}, score=score,
                       confidence=confidence, created_at=t0 + timedelta(days=i),
                       feedback={"verdict": "correct" if score else "incorrect",
                                 "misconceptions": list(misconceptions) if not score else []}))
    db.flush()
    return item


def test_topic_note_puts_open_mistakes_first_and_keeps_history_short(db, graph, vault):
    _mcq_attempts(db, "py-loops", "Fixed long ago", [0.0, 1.0, 1.0], level=2)
    _mcq_attempts(db, "py-loops", "Still wrong", [0.0, 0.0], misconceptions=["Thinks a for loop runs once"])
    notes.write_topic_note(db, graph, "py-loops", vault)
    post = frontmatter.load(vault.path(notes.topic_rel(graph.topics["py-loops"])))
    text = post.content
    assert text.index("Still wrong") < text.index("Fixed long ago")  # still to get right comes first
    assert "_1 earlier try, none right_" in text and "_2 earlier tries, last right" in text
    assert post["open_mistakes"] == 2 and post["last_studied"] and post["right_recent"] is not None
    assert "py-loops" in post["aliases"] and post["order"] == graph.topics["py-loops"].order_index


def test_misconceptions_show_until_put_right_and_merge_rewordings():
    from datetime import datetime

    from swe_tutor.db.models import Attempt, Item

    def m(text, fixed):
        a = Attempt(feedback={"misconceptions": [text]})
        a.item = Item(topic_id="t", level=1)
        return notes.Mistake(a, datetime(2026, 1, 1) if fixed else None)

    still, put_right = notes.current_misconceptions([
        m("Believes a 95% interval contains the true mean with probability 95%", False),
        m("Believes the 95% interval contains the true mean with 95% probability", False),  # same belief
        m("Thinks a tuple can be changed in place", True),
        m("Thinks a tuple can be changed in place", False),  # wrong again since: not put right
        m("Thinks git add commits", True),
    ])
    assert [t for t, _ in still] == ["Believes a 95% interval contains the true mean with probability 95%",
                                     "Thinks a tuple can be changed in place"]
    assert [t for t, _ in put_right] == ["Thinks git add commits"]


def test_bases_files_are_valid_and_use_properties_the_tutor_writes(db, graph, vault):
    import re

    import yaml

    from swe_tutor.vault import bases

    notes.write_topic_note(db, graph, "py-loops", vault)
    topic_props = set(frontmatter.load(vault.path(notes.topic_rel(graph.topics["py-loops"]))).metadata)
    lesson_props = {"topic", "level", "track", "skills", "created", "tags"}
    assert bases.write_bases(vault, SE)  # a subject's own views, in its folder
    for name in {**bases.ROOT_FILES, **bases.subject_files(SE)}:
        spec = yaml.safe_load(vault.path(name).read_text())
        assert spec["views"] and all(v["type"] in ("table", "cards", "list", "kanban") for v in spec["views"])
        known = topic_props if name.endswith("Study.base") else lesson_props
        expressions = [*spec.get("formulas", {}).values()]
        for v in [spec, *spec["views"]]:
            for group in v.get("filters", {}).values():
                expressions += group
        for expr in expressions:
            bare = re.sub(r'"[^"]*"', "", expr)  # drop string literals
            # Names not after a dot (methods, this.x) and not called as functions.
            for prop in re.findall(r"(?<![.\w])([a-z_]+)\b(?!\s*\()", bare):
                assert prop in known | {"this", "file"}, f"{name}: unknown property {prop} in {expr}"
        for view in spec["views"]:
            for prop in view.get("order", []) + [s["property"] for s in view.get("sort", [])]:
                bare = prop.removeprefix("formula.")
                assert prop.startswith("file.") or bare in known or bare in spec.get("formulas", {}), (name, prop)
    # Embeds point at views that exist.
    study = {v["name"] for v in yaml.safe_load(vault.path(f"{SE}/Study.base").read_text())["views"]}
    assert {"Continue", "This track"} <= study


def test_setup_points_daily_notes_at_sessions_and_keeps_your_settings(tmp_path):
    import json

    from swe_tutor.vault import obsidian

    cfg = tmp_path / ".obsidian"
    cfg.mkdir()
    (cfg / "daily-notes.json").write_text(json.dumps({"template": "My template"}))
    (cfg / "types.json").write_text(json.dumps({"types": {"next_review": "text", "mine": "checkbox"}}))
    (tmp_path / "2026-10-04.md").write_text("")
    (tmp_path / "2026-10-05.md").write_text("I wrote this")
    obsidian.setup(tmp_path)
    obsidian.setup_subjects(tmp_path, [(SE, "Software engineering"), ("Psychology", "Psychology")])
    daily = json.loads((cfg / "daily-notes.json").read_text())  # the first subject's study logs
    assert daily == {"template": "My template", "folder": f"{SE}/Sessions", "format": "YYYY-MM-DD"}
    types = json.loads((cfg / "types.json").read_text())["types"]
    assert types["mine"] == "checkbox" and types["next_review"] == "text" and types["last_studied"] == "date"
    assert not (tmp_path / "2026-10-04.md").exists() and (tmp_path / "2026-10-05.md").exists()


def test_lesson_note_links_levels_and_ends_with_its_check_questions(db, graph, vault):
    from swe_tutor.db.models import Item, Lesson

    check = Item(topic_id="py-loops", level=2, kind="mcq", prompt="Which loop counts?",
                 data={"choices": ["for", "goto"], "answer_index": 0})
    db.add(check)
    db.flush()
    l1 = Lesson(topic_id="py-loops", level=1, style="worked", content={"title": "Loops L1"})
    l2 = Lesson(topic_id="py-loops", level=2, style="worked", content={
        "title": "Loops L2", "parts": [{"skill": "Counting", "explanation_md": "x", "worked_example": {},
                                        "item_ids": [check.id]}]})
    db.add_all([l1, l2])
    db.flush()
    notes.write_lesson_note(db, graph, l2, vault, studied={("py-loops", 1), ("py-loops", 2)})
    post = frontmatter.load(vault.path(f"{SE}/Lessons/{notes.lesson_name(graph.topics['py-loops'], 2)}.md"))
    assert "← [[Lessons/Loops (L1)|L1 Recall]]" in post.content or "← [[Loops (L1)|L1 Recall]]" in post.content
    assert "## Test yourself" in post.content and "Which loop counts?" in post.content
    assert "> [!success]- Answer\n> **A.** for" in post.content
    assert post["skills"] == ["Counting"] and post["track"]


def test_matrices_written_as_lists_show_as_maths():
    from swe_tutor.vault.notes import latex_matrices

    assert latex_matrices("Let A = [[1, 2], [3, -4]].") == "Let A = $\\begin{pmatrix} 1 & 2 \\\\ 3 & -4 \\end{pmatrix}$."
    code = "Use `np.array([[1, 2]])`, $[[1, 2]]$, [['a', 'b']] and\n```python\nM = [[1, 2], [3, 4]]\n```"
    assert latex_matrices(code) == code  # code, existing maths and lists of strings stay as they are


def test_iconic_and_minimal_are_set_up_once_if_installed(tmp_path):
    import json

    from swe_tutor.vault import obsidian

    plugins = tmp_path / ".obsidian" / "plugins"
    assert not obsidian.setup_iconic(tmp_path) and not obsidian.setup_minimal(tmp_path)  # not installed
    (plugins / "iconic").mkdir(parents=True)
    (plugins / "iconic" / "data.json").write_text(json.dumps({"fileRules": [{"id": "abc", "name": "Mine"}],
                                                               "fileIcons": {"x.md": {"icon": "lucide-star"}}}))
    (plugins / "obsidian-minimal-settings").mkdir()  # installed, never opened: no data.json yet
    assert obsidian.setup_iconic(tmp_path) and obsidian.setup_minimal(tmp_path)
    data = json.loads((plugins / "iconic" / "data.json").read_text())
    assert data["fileRules"][0]["id"] == "abc"  # your rules first, so they win
    assert {r["id"] for r in data["fileRules"][1:]} == {r["id"] for r in obsidian.FILE_RULES}
    assert data["fileIcons"] == {"x.md": {"icon": "lucide-star"}} and len(data["folderRules"]) == len(obsidian.FOLDER_RULES)
    topic = next(r for r in data["fileRules"] if r["id"] == "swe-topic-learning")
    assert {"source": "property:status", "operator": "is", "value": "learning"} in topic["conditions"]
    assert json.loads((plugins / "obsidian-minimal-settings" / "data.json").read_text()) == obsidian.MINIMAL
    assert not obsidian.setup_iconic(tmp_path) and not obsidian.setup_minimal(tmp_path)  # once per version


def test_breadcrumbs_trails_run_through_prerequisites_once_it_has_settings(tmp_path):
    import json

    from swe_tutor.vault import obsidian

    plugin = tmp_path / ".obsidian" / "plugins" / "breadcrumbs"
    plugin.mkdir(parents=True)
    assert not obsidian.setup_breadcrumbs(tmp_path)  # not run yet: nothing to merge with, so it waits
    (plugin / "data.json").write_text(json.dumps({  # as Breadcrumbs writes it, with a field of yours
        "edge_fields": [{"label": "up"}, {"label": "down"}, {"label": "mine"}],
        "edge_field_groups": [{"label": "ups", "fields": ["up"]}, {"label": "downs", "fields": ["down"]}],
        "implied_relations": {"transitive": [{"name": "", "chain": [{"field": "up"}], "close_field": "down",
                                              "close_reversed": True, "rounds": 1}]},
        "views": {"page": {"trail": {"enabled": True, "field_group_labels": ["ups"]}}}}))
    assert obsidian.setup_breadcrumbs(tmp_path)
    data = json.loads((plugin / "data.json").read_text())
    assert [f["label"] for f in data["edge_fields"]] == ["up", "down", "mine", "prerequisites", "track", "leads to"]
    groups = {g["label"]: g["fields"] for g in data["edge_field_groups"]}
    assert groups == {"ups": ["up", "prerequisites", "track"], "downs": ["down", "leads to"]}
    closes = [(r["chain"][0]["field"], r["close_field"]) for r in data["implied_relations"]["transitive"]]
    assert closes == [("up", "down"), ("prerequisites", "leads to"), ("leads to", "prerequisites")]
    assert data["views"]["page"]["trail"] == {"enabled": True, "field_group_labels": ["ups"]}
    # "unlocks" is a count on topic notes: a Breadcrumbs field of that name would read it as links.
    assert "unlocks" not in [f["label"] for f in data["edge_fields"]]
    assert not obsidian.setup_breadcrumbs(tmp_path)  # once per version


def test_status_colours_stand_out_on_the_dark_graph():
    from swe_tutor.vault import obsidian

    def luminance(hex_colour):
        rgb = [int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5)]
        r, g, b = (c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    background = luminance("#262626")  # Minimal's dark graph
    for status, colour in obsidian.STATUS_COLOURS.items():
        assert (luminance(colour) + 0.05) / (background + 0.05) >= 3, status


def test_iconic_folder_rules_match_notes_inside_a_subject_folder():
    from swe_tutor.vault import obsidian

    def matches(cond, path):  # Iconic's path operators, case-insensitive
        value, path = cond["value"].lower(), path.lower()
        return {"contains": value in path, "startsWith": path.startswith(value)}[cond["operator"]]

    for folder, note in (("Topics", "API design.md"), ("Lessons", "Loops (L1).md"), ("Tracks", "Maths for ML.md")):
        conds = [r["conditions"][0] for r in obsidian.FILE_RULES if r["conditions"][0] == obsidian._in(folder)]
        assert conds and all(matches(c, f"{SE}/{folder}/{note}") for c in conds)
        assert not matches(obsidian._in(folder), f"{SE}/Concepts/{folder} and more.md")


def test_notes_keep_your_cssclasses_and_show_their_title_once(vault, tmp_path):
    import frontmatter

    rel = f"{SE}/Topics/Example.md"
    vault.write_note(rel, {"cssclasses": ["swe-topic", "swe-status-learning"]}, "{{topic}}", {"topic": "Body"})
    path = vault.path(rel)
    post = frontmatter.load(path)
    post["cssclasses"] = [*post["cssclasses"], "my-class"]  # one of yours
    path.write_text(frontmatter.dumps(post))
    vault.write_note(rel, {"cssclasses": ["swe-topic", "swe-status-done"]}, "{{topic}}", {"topic": "Body"})
    assert frontmatter.load(path)["cssclasses"] == ["swe-topic", "swe-status-done", "my-class"]
    from swe_tutor.vault import notes

    assert not notes.TOPIC_TEMPLATE.startswith("# ") and notes.LESSON_TEMPLATE.startswith("# ")


def test_a_lesson_notes_code_explanation_is_a_folded_callout_under_the_code(db, graph, vault):
    from swe_tutor.db.models import Lesson

    explained = "Send one:\n\n```python\ns.sendto(b\"hi\", (\"127.0.0.1\", 9999))\n```\n\n```explain\n- `sendto`: one datagram.\n```"
    lesson = Lesson(topic_id="py-loops", level=2, style="worked", content={
        "title": "t", "hook": "h", "key_takeaways": [], "common_mistakes": [], "parts": [{
            "skill": "s", "explanation_md": explained, "item_ids": [],
            "worked_example": {"problem": "p", "steps": [], "final_answer": "a"}}]})
    db.add(lesson)
    db.flush()
    notes.write_lesson_note(db, graph, lesson, vault)
    text = vault.path(f"{SE}/Lessons/Loops (L2).md").read_text()
    assert '```\n\n> [!note]- What this code does\n> - `sendto`: one datagram.' in text
    assert "```explain" not in text


def test_topic_note_marks_a_level_taking_it_slower(db, graph, vault):
    mastery.infer_known(db, "tool-shell", 2)
    row = mastery.get_or_create(db, "tool-shell", 3)
    row.alpha, row.beta, row.direct_attempts = 7.0, 4.0, 14
    db.flush()
    notes.write_topic_note(db, graph, "tool-shell", vault)
    text = vault.path(notes.topic_rel(graph.topics["tool-shell"])).read_text()
    assert "| 🐢 |" in text and "🐢 taking it slower (L3: 14 answers without learning it)" in text


def test_graph_views_section_interviews_and_codebases():
    from swe_tutor.vault import obsidian

    everything = [g["query"] for g in obsidian.EVERYTHING_VIEW["colorGroups"]]
    for folder in ("Interviews", "Codebases"):
        # Their notes link many topics: on the knowledge map they'd be grey hubs pulling tracks together.
        assert f"-path:{folder}" in obsidian.NOT_THE_MAP
        assert f"path:{folder}" in everything and f"path:{folder}" in obsidian.TUTOR_QUERIES
        assert any(obsidian._path_has(folder) in shape for shape in obsidian.SHAPES.values())
        assert any(obsidian._in(folder) in r["conditions"] for r in obsidian.FILE_RULES)
        assert any(obsidian._named(folder) in r["conditions"] for r in obsidian.FOLDER_RULES)


def test_sync_retires_notes_the_curriculum_no_longer_writes(db, graph, vault):
    from swe_tutor.vault.writer import MY_NOTES_PLACEHOLDER

    template = "{{body}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"
    removed = {"tutor_id": "gone-topic", "tags": ["swe-tutor", "track/tooling", "status/not-started"]}
    vault.write_note(f"{SE}/Topics/Removed topic.md", removed, template, {"body": "old"})
    vault.write_note(f"{SE}/Topics/Removed but annotated.md", {**removed, "tutor_id": "gone-2"},
                     template.replace(MY_NOTES_PLACEHOLDER, "My own thoughts."), {"body": "old"})
    vault.write_note(f"{SE}/Topics/Removed but tagged.md", {**removed, "tutor_id": "gone-3",
                                                      "tags": [*removed["tags"], "favourite"]}, template, {"body": "old"})
    vault.write_note(f"{SE}/Topics/Mine.md", {"tags": ["ideas"]}, template, {"body": "a note of my own"})
    real = graph.topics["tool-shell"]
    notes.write_topic_note(db, graph, real.id, vault)  # already there: the old-name copy isn't adopted, it's left over
    vault.write_note(f"{SE}/Topics/{real.name} (old name).md", {**removed, "tutor_id": real.id}, template, {"body": "old"})
    lesson = {"topic": f"[[{real.name}]]", "level": 1, "tags": ["swe-tutor", "lesson", "track/tooling"]}
    vault.write_note(f"{SE}/Lessons/Renamed topic (L1).md", lesson, template, {"body": "old"})
    vault.write_note(f"{SE}/Lessons/{notes.lesson_name(real, 1)}.md", lesson, template, {"body": "not studied, still current"})
    vault.write_note(f"{SE}/Concepts/Dropped concept.md", {"concept_id": "gone", "tags": ["swe-tutor", "concept"]},
                     template, {"body": "old"})
    vault.write_note(f"{SE}/Tracks/Dropped track.md", {"tutor_track": "gone", "tags": ["swe-tutor", "track"]},
                     template, {"body": "old"})

    notes.sync_all(db, commit=False)

    trash = vault.root / ".trash"
    for rel in [f"{SE}/Topics/Removed topic.md", f"{SE}/Topics/{real.name} (old name).md", f"{SE}/Lessons/Renamed topic (L1).md",
                f"{SE}/Concepts/Dropped concept.md", f"{SE}/Tracks/Dropped track.md"]:
        assert not vault.path(rel).exists() and (trash / rel).exists(), rel  # in Obsidian's trash, recoverable
    for rel in [f"{SE}/Topics/Removed but annotated.md", f"{SE}/Topics/Removed but tagged.md", f"{SE}/Topics/Mine.md",
                f"{SE}/Lessons/{notes.lesson_name(real, 1)}.md", notes.topic_rel(real)]:
        assert vault.path(rel).exists(), rel  # your words, your tags, your notes and current notes stay


def test_tracks_sharing_an_order_are_listed_by_id(graph):
    tied = [t for t in graph.tracks.values() if t.order_index == graph.tracks["frontend"].order_index]
    assert len(tied) > 1  # frontend and javascript: a concept note listed them in either order
    ids = [t.id for t in notes.ordered_tracks(graph, reversed(sorted(t.id for t in tied)))]
    assert ids == sorted(ids)
    assert [t.id for t in notes.ordered_tracks(graph)] == [
        t.id for t in sorted(graph.tracks.values(), key=lambda t: (t.order_index, t.id))]
