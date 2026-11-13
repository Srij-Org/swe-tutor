"""The interview ladder (engine/ladder.py): pure rules for how big and how guided the next
interview question is."""

import pytest

from swe_tutor.engine import ladder
from swe_tutor.engine.mastery import CORRECT_SCORE

GOOD, MID, POOR = CORRECT_SCORE, (CORRECT_SCORE + ladder.POOR_BELOW) / 2, ladder.POOR_BELOW / 2


def at(kind: str, rung: int) -> dict:
    return ladder.jump(ladder.new_state(), kind, rung)


def test_a_new_learner_starts_at_the_bottom_of_both_ladders():
    state = ladder.new_state()
    assert ladder.shape(state, "design") == {
        "kind": "design",
        "rung": 1,
        "name": ladder.RUNG_NAMES["design"][1],
        "timed": False,
        "pausable": True,
        "tutor": True,
        "help": "guide",
        "section": 0,
    }
    coding = ladder.shape(state, "coding")
    assert (coding["rung"], coding["mode"], coding["difficulty"], coding["help"]) == (1, "plan", 1, "guide")


def test_rung_one_of_design_is_passed_section_by_section_in_order():
    state = ladder.new_state()
    for section in range(ladder.SECTIONS - 1):
        assert ladder.needed_section(state) == section
        state, out = ladder.record(state, "design", GOOD, section=section)
        assert out["moved"] is None
    state, out = ladder.record(state, "design", GOOD, section=4)
    assert out["moved"] == "up" and state["design"]["rung"] == 2


def test_a_weak_section_is_asked_again_before_the_next_one():
    state, _ = ladder.record(ladder.new_state(), "design", MID, section=0)
    assert ladder.needed_section(state) == 0
    state, _ = ladder.record(state, "design", GOOD, section=0)
    assert ladder.needed_section(state) == 1


def test_two_good_results_in_a_row_move_up_and_a_middling_one_breaks_the_run():
    state = at("coding", 2)
    state, out = ladder.record(state, "coding", GOOD)
    assert out["moved"] is None
    state, _ = ladder.record(state, "coding", MID)
    state, out = ladder.record(state, "coding", GOOD)
    assert out["moved"] is None and state["coding"]["rung"] == 2
    state, out = ladder.record(state, "coding", GOOD)
    assert out == {"result": GOOD, "moved": "up", "rung": 3, "name": ladder.RUNG_NAMES["coding"][3]}
    assert (state["coding"]["good"], state["coding"]["poor"]) == (0, 0)


def test_two_poor_results_in_a_row_drop_back_one_rung_but_never_below_the_first():
    state = at("coding", 3)
    state, out = ladder.record(state, "coding", POOR)
    assert out["moved"] is None
    state, out = ladder.record(state, "coding", POOR)
    assert out["moved"] == "down" and state["coding"]["rung"] == 2
    state = at("coding", 1)
    for _ in range(3):
        state, out = ladder.record(state, "coding", POOR)
    assert state["coding"]["rung"] == 1 and out["moved"] is None


def test_the_top_rung_is_the_top():
    state = at("coding", 4)
    for _ in range(3):
        state, out = ladder.record(state, "coding", GOOD)
    assert state["coding"]["rung"] == 4 and out["moved"] is None


def test_a_design_unit_is_marked_by_the_mean_of_its_sections():
    state = at("design", 3)
    for section, score in enumerate((GOOD, GOOD, GOOD, GOOD, POOR)):
        state, out = ladder.record(state, "design", score, section=section, start=section == 0, end=section == 4)
        if section < 4:
            assert out is None
    assert out["result"] == pytest.approx(round((4 * GOOD + POOR) / 5, 3))
    assert state["design"]["sections"][4] == POOR


def test_starting_a_unit_again_forgets_a_sitting_left_part_way():
    state = at("design", 4)
    state, _ = ladder.record(state, "design", POOR, section=0, start=True, end=False)
    for section in range(5):
        state, out = ladder.record(state, "design", GOOD, section=section, start=section == 0, end=section == 4)
    assert out["result"] == GOOD


def test_dropping_back_to_rung_one_leaves_a_section_to_work_on():
    state = at("design", 2)
    for _ in range(2):
        for section in (0, 1, 2):
            state, out = ladder.record(state, "design", POOR, section=section, start=section == 0, end=section == 2)
    assert out["moved"] == "down" and state["design"]["rung"] == 1
    assert ladder.needed_section(state) == 0
    state, out = ladder.record(state, "design", GOOD, section=0)
    assert state["design"]["rung"] == 1


def test_which_sections_each_rung_asks():
    assert ladder.design_stages(1, section=3) == [3]
    assert ladder.design_stages(2, pointer=0) == [0, 1, 2]
    assert ladder.design_stages(2, pointer=1) == [1, 2]
    assert ladder.design_stages(2, pointer=3) == [3, 4]
    assert ladder.design_stages(3, pointer=2) == [2, 3, 4]
    assert ladder.design_stages(4, pointer=2) == [0, 1, 2, 3, 4]


def test_help_fades_as_you_climb():
    helps = [ladder.shape(at("design", r), "design")["help"] for r in ladder.RUNGS]
    assert helps == ["guide", "guide", "checklist", None]
    top = ladder.shape(at("design", 4), "design")
    assert top["timed"] and not top["pausable"] and not top["tutor"]
    modes = [ladder.shape(at("coding", r), "coding")["mode"] for r in ladder.RUNGS]
    assert modes == ["plan", "guided", "full", "timed"]


def test_lessons_come_first_once_each_and_never_inside_a_timed_sitting():
    state = ladder.new_state()
    assert ladder.lessons_for(state, "design", [1]) == ["iv-design-estimates"]
    assert ladder.lessons_for(state, "design", [2], ml=True) == ["iv-design-api-data", "iv-design-ml"]
    state = ladder.mark_taught(state, "iv-design-estimates")
    assert ladder.lessons_for(state, "design", [1]) == []
    assert ladder.lessons_for(state, "coding") == ["iv-code-plan", "iv-code-complexity"]
    assert ladder.lessons_for(ladder.jump(state, "coding", 2), "coding") == [
        "iv-code-plan",
        "iv-code-complexity",
        "iv-code-test",
    ]
    assert ladder.lessons_for(ladder.jump(state, "design", 4), "design", [0, 1, 2, 3, 4]) == []


def test_placement_from_existing_marks_never_reaches_the_top():
    assert ladder.place([[]] * 5, [], [])["design"]["rung"] == 1
    poor_sections = [[POOR], [GOOD], [GOOD], [GOOD], [GOOD]]
    assert ladder.place(poor_sections, [], [])["design"]["rung"] == 1
    good_sections = [[POOR, GOOD]] * 5
    assert ladder.place(good_sections, [MID], [])["design"]["rung"] == 2
    assert ladder.place(good_sections, [GOOD, GOOD], [])["design"]["rung"] == 3
    assert ladder.place([[]] * 5, [], [POOR, POOR])["coding"]["rung"] == 1
    assert ladder.place([[]] * 5, [], [MID, MID])["coding"]["rung"] == 2
    assert ladder.place([[]] * 5, [], [GOOD] * 6)["coding"]["rung"] == 3
    assert ladder.place([[]] * 5, [], [])["placed"] is True


def test_jumping_by_hand_starts_the_run_again():
    state = at("coding", 2)
    state, _ = ladder.record(state, "coding", GOOD)
    state = ladder.jump(state, "coding", 4)
    assert (state["coding"]["rung"], state["coding"]["good"]) == (4, 0)
    with pytest.raises(ValueError):
        ladder.jump(state, "coding", 5)
    with pytest.raises(ValueError):
        ladder.jump(state, "knowledge", 1)


def test_a_stored_state_missing_fields_is_filled_in():
    state = ladder.normal({"design": {"rung": 9}, "taught": ["x", "x"]})
    assert state["design"]["rung"] == 4 and state["design"]["sections"] == [None] * 5
    assert state["coding"] == ladder.new_kind() and state["taught"] == ["x"]


def test_the_summary_names_rungs_and_sections():
    state, _ = ladder.record(ladder.new_state(), "design", GOOD, section=0)
    s = ladder.summary(state)
    assert s["design"]["sections"][0] == {"name": "Requirements", "score": GOOD, "good": True}
    assert [r["rung"] for r in s["coding"]["rungs"]] == [1, 2, 3, 4]
