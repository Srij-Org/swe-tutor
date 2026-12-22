"""Parsons marking: any order that does the same thing is right, even when the program prints nothing."""

from swe_tutor.db.models import Item
from swe_tutor.engine.mastery import CORRECT_SCORE
from swe_tutor.engine.session import item_payload
from swe_tutor.llm import generate
from swe_tutor.llm.grade import grade_parsons
from swe_tutor.llm.schemas import GeneratedItem

WINDOWS = [
    "def revenue_in_windows(sales, windows):",
    "    running = [0]",
    "    for amount in sales:",
    "        running.append(running[-1] + amount)",
    "    results = []",
    "    for start, end in windows:",
    "        results.append(running[end + 1] - running[start])",
    "    return results",
]


def _score(correct: list[str], given: list[str]) -> float:
    item = Item(kind="parsons", data={"lines": correct})
    return grade_parsons(item, {"lines": given}).score


def _moved(lines: list[str], src: int, dst: int) -> list[str]:
    out = list(lines)
    out.insert(dst, out.pop(src))
    return out


def test_the_stored_order_is_right():
    assert _score(WINDOWS, WINDOWS) == 1.0


def test_an_independent_line_may_move_in_a_function_that_prints_nothing():
    # `results = []` first: nothing reads it until the second loop.
    assert _score(WINDOWS, _moved(WINDOWS, 4, 1)) == 1.0


def test_a_line_moved_past_what_it_depends_on_is_wrong():
    # The second loop before the running totals are built reads `running` too early.
    given = [WINDOWS[0], WINDOWS[1], WINDOWS[4], WINDOWS[5], WINDOWS[6], WINDOWS[2], WINDOWS[3], WINDOWS[7]]
    assert _score(WINDOWS, given) < CORRECT_SCORE


def test_return_cannot_move():
    assert _score(WINDOWS, _moved(WINDOWS, 7, 4)) < CORRECT_SCORE


def test_a_line_moved_into_another_block_is_wrong():
    # Same text and indentation, but now inside the first loop: results is reset every pass.
    given = [WINDOWS[0], WINDOWS[1], WINDOWS[2], WINDOWS[3], "        results = []", WINDOWS[5], WINDOWS[6], WINDOWS[7]]
    assert _score(WINDOWS, given) < CORRECT_SCORE


def test_two_prints_are_not_independent():
    correct = ["def show(a, b):", "    print(a)", "    print(b)", "    return a"]
    assert _score(correct, _moved(correct, 2, 1)) < CORRECT_SCORE


def test_mutating_a_shared_list_orders_the_lines():
    correct = ["def f():", "    xs = []", "    xs.append(1)", "    xs.append(2)", "    return xs"]
    assert _score(correct, _moved(correct, 3, 2)) < CORRECT_SCORE


def test_lines_that_do_not_compile_are_wrong():
    assert _score(WINDOWS, _moved(WINDOWS, 0, 3)) < CORRECT_SCORE


# A blank line between a function and what follows it is layout, not a line to place.
SPACED = ["def cost(kg):", "    return 4.0 + 2.5 * kg", "", 'if __name__ == "__main__":', "    print(cost(3))"]
PLACED = [line for line in SPACED if line]


def _generated(lines: list[str]) -> GeneratedItem:
    return GeneratedItem(
        kind="parsons", difficulty=1, prompt="Q", choices=[], answer_index=-1, expected_output="", parsons_lines=lines,
        starter_code="", tests="", reference_answer="", rubric=[], explanation="", concepts=[],
    )


def test_a_new_question_is_kept_without_its_blank_lines():
    kept = generate.validate_item(_generated([*SPACED, "   "]))
    assert kept is not None and kept.parsons_lines == PLACED


def test_blank_lines_do_not_make_up_a_question():
    assert generate.validate_item(_generated(["a = 1", "", "print(a)"])) is None


def test_a_stored_blank_line_is_never_offered():
    item = Item(id=1, kind="parsons", prompt="Q", level=1, difficulty=1, data={"lines": SPACED})
    assert sorted(item_payload(item)["lines"]) == sorted(PLACED)


def test_a_stored_blank_line_is_never_marked():
    assert _score(SPACED, PLACED) == 1.0
    assert _score(SPACED, SPACED) == 1.0  # answered while the blank was still offered
    assert _score(SPACED, _moved(PLACED, 1, 3)) < CORRECT_SCORE
