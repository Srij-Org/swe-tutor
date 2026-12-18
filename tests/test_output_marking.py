"""Marking "What does it print?" answers: layout, small slips and wrong values are told apart
(runner/outputs.py), so a slip is partly right rather than a miss."""

import pytest

from swe_tutor.db.models import Item
from swe_tutor.engine import mastery
from swe_tutor.llm import grade
from swe_tutor.runner import outputs


def _mark(expected, given):
    item = Item(topic_id="py-loops", level=1, kind="predict_output", prompt="Prints?", data={"expected_output": expected})
    return grade.grade(item, {"output": given})


@pytest.mark.parametrize(("expected", "given"), [
    ("[1, 2, 5, 9]\n", "[1,2,5,9]"),  # spaces after commas
    ("'  7 '\n'7'\nstr int\n", '"  7 "\n"7"\nstr int'),  # quote style
    ("25 40 41\n", "25\n40\n41"),  # line breaks for spaces
    ("total: 12\n", "total:12"),
    ("{3, 4, 5}\n", "{5, 4, 3}"),  # a set has no order
    ("<class 'float'> <class 'bool'> 8\n", "<class='float'> <class='bool'> 8"),
    ("<class 'bool'>\n", "<class bool>"),
    ("{'a': 5, 'k': 4}\n", "{'a':5,'k':4}\n\n"),
])
def test_layout_alone_is_right_but_not_full_marks(expected, given):
    out = _mark(expected, given)
    assert out.score == outputs.LAYOUT_SCORE >= mastery.CORRECT_SCORE
    assert out.feedback["verdict"] == "correct" and out.feedback["output_note"]


@pytest.mark.parametrize(("expected", "given"), [
    ("1.0\n", "1"),
    ("1\n", "1.0"),
    ("110.00000000000001\n150.0\n60.0\n", "110\n150\n60"),
    ("3 x 4.50 = 13.50\n", "3 x 4.50 = 13.5"),
    ("5\n", "'5'"),
    ("'Paris'\n", "Paris"),
    ("'New York'\n", "New York"),
    ("[2, 5, 7]\n5 3\n", "{2, 5, 7}\n5 3"),  # a set for a list
    ("[3, 18, 21]\n", "{3, 18, 21}"),  # as typed, whatever order sorting would give
    ("{3, 18}\n", "{18, 3.0}"),
    ("ana [3, 7]\n", "ana (3, 7)"),
    ("[ 4 10 18]\n", "[4, 10, 18]"),  # a numpy array's commas
    ("[1, 2]\n", "[1 2]"),
    ("1,000\n", "1000"),
    ("Build 1.5\n", "Build: 1.5"),
    ("<class 'float'>\n25\n", "float\n25"),
    ("<class 'bool'>\n91\n<class 'NoneType'>\n", "<class bool>\n91\nnoneType"),
    ("None True\n", "none true"),
    ("a b\ncd\n5\n", "ab\nc\nd\n5"),  # spacing inside text
    ("steps + 1=6\n", "steps + 1= 6"),
    ("a||b| c\n", "a||b|c"),
])
def test_a_small_slip_is_partly_right(expected, given):
    out = _mark(expected, given)
    assert out.score == outputs.SLIP_SCORE and mastery.is_partly_right(out.score)
    assert out.feedback["verdict"] == "partially_correct" and out.feedback["output_note"]


@pytest.mark.parametrize(("expected", "given"), [
    ("1 2\n", "12"),
    ("3 1.5\n", "31.5"),
    ("5\n", "-5"),
    ("3 -2\n", "3 2"),
    ("'  7 '\n", "'7'"),  # spaces inside quotes are the value
    ("'  7 '\n", "' 7 '"),
    ("['', 'a', '', 'b', '']\n", "['a', 'b']"),
    ("['a b']\n", "['a', 'b']"),
    ("['ab']\n", "['a', 'b']"),
    ("[100, 200]\n", "[100200]"),
    ("hello\n", "heLLo"),
    ("{0, 1, 2}\n", "{0, 2, 1, 2}"),
    ("{(1, 2), (3, 4)}\n", "{(1, 4), (3, 2)}"),
    ("[1, 2]\n", "[2, 1]"),
    ("12345678901234567\n", "12345678901234568"),
    ("True\n", "1"),
    ("6\n", "5"),
    ("6\n", ""),
    ("6\n", "   "),
])
def test_a_wrong_value_is_wrong(expected, given):
    out = _mark(expected, given)
    assert out.score == 0.0 and out.feedback["verdict"] == "incorrect"


def test_mostly_right_lines_earn_a_share_but_stay_a_miss():
    assert _mark("a\nb\n", "a\nc").score == 0.5
    assert _mark("1\n2\n3\n4\n5\n", "1\n2\n3\n4\n6").score == outputs.WRONG_CAP < mastery.PARTLY_SCORE
    assert _mark("2\n6\n12\n", "12").score == pytest.approx(0.333)
    # A slip on a line still earns that line's share.
    assert _mark("1.0\n2\n3\n", "1\n8\n9").score == 0.25
    # Extra lines don't pay.
    assert _mark("3\n", "1\n2\n3\n4").score == 0.25


def test_the_worst_line_sets_the_mark():
    assert _mark("[1, 2]\n1.0\nok\n", "[1,2]\n1\nok").score == outputs.SLIP_SCORE
    assert _mark("a\nb\n", "a\nb").score == 1.0 and "output_note" not in _mark("a\nb\n", "a\nb").feedback


def test_an_explanation_after_the_output_never_costs_marks():
    why = "\n\nbecause / always gives a float in Python"
    assert _mark("1.0\n", "1.0" + why).score == 1.0
    assert _mark("1.0\n", "1" + why).score == outputs.SLIP_SCORE
    assert _mark("1.0\n", "2" + why).score < mastery.PARTLY_SCORE
