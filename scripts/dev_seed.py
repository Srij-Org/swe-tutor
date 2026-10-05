"""Development only: seed a throwaway database with hand-written items and a lesson.

Lets you click through every question type in the UI without an API key. Never point this at
your real data directory; use it like:

    TUTOR_DATA_DIR=/tmp/tutor-demo/data TUTOR_VAULT_DIR="/tmp/tutor-demo/SWE Brain" \
        uv run python scripts/dev_seed.py
"""

from swe_tutor.api.app import startup
from swe_tutor.config import get_settings
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import Item, Lesson

LESSON = {
    "title": "Running Python code",
    "hook": "Every program you'll ever ship starts with the interpreter reading a file top to bottom.",
    "explanation_md": "Python runs your file **line by line, top to bottom**.\n\n```python\nprint('hello')\nprint(2 + 3)\n```\n\nprints `hello` then `5`.",
    "worked_example": {
        "problem": "What does `print(1); print(1 + 1)` show?",
        "steps": [{"step": "The first `print` shows `1`.", "why_prompt": "Why first?", "why_answer": "Statements run in order."},
                  {"step": "`1 + 1` is evaluated to `2`, then printed.", "why_prompt": "When is `1 + 1` computed?",
                   "why_answer": "Arguments are evaluated before the function is called."}],
        "final_answer": "`1` then `2` on separate lines.",
    },
    "faded_example": {"problem": "Print your name, then 10 * 4.", "partial_solution": "```python\nprint('Ada')\nprint(____)\n```",
                      "solution": "```python\nprint('Ada')\nprint(10 * 4)\n```"},
    "key_takeaways": ["Code runs top to bottom", "print() writes a line to the terminal"],
    "common_mistakes": ["Forgetting quotes around text", "Expecting `print(1 + 1)` to show `1 + 1`"],
}

ITEMS = [
    ("mcq", 1, "Which command runs the file `hello.py`?", {
        "choices": ["python hello.py", "run hello.py", "open hello.py", "hello.py --python"], "answer_index": 0,
        "explanation": "`python <file>` asks the interpreter to execute the file.", "reference_answer": "python hello.py"}),
    ("predict_output", 1, "What does this print?\n\n```python\nx = 3\nprint(x * 2)\nprint('x')\n```", {
        "expected_output": "6\nx\n", "explanation": "`x * 2` is 6; `'x'` is the text x, not the variable.", "reference_answer": ""}),
    ("parsons", 1, "Arrange the lines so the program prints `Hello` then `Bye`.", {
        "lines": ["greeting = 'Hello'", "print(greeting)", "print('Bye')"], "explanation": "Assign before use; statements run in order.",
        "reference_answer": ""}),
    ("code", 1, "Write `double(n)` that returns twice `n`.", {
        "starter_code": "def double(n):\n    \"\"\"double(3) == 6\"\"\"\n    pass\n",
        "tests": "from solution import *\n\ndef test_small():\n    assert double(3) == 6\n\ndef test_zero():\n    assert double(0) == 0\n",
        "reference_answer": "def double(n):\n    return 2 * n\n", "explanation": "Multiply by two and return it."}),
    ("short", 1, "In one or two sentences: what is the difference between printing a value and returning it?", {
        "rubric": ["print shows output to the user", "return hands a value back to the caller"],
        "reference_answer": "print writes to the terminal; return gives the value back to the code that called the function.",
        "explanation": ""}),
]


def main() -> None:
    settings = get_settings()
    assert "tutor.db" in str(settings.db_path) and "/Documents/" not in str(settings.data_dir), "use a temp TUTOR_DATA_DIR"
    startup()
    with session_scope() as db:
        db.add(Lesson(topic_id="py-running-code", level=1, style="worked", content=LESSON))
        for kind, level, prompt, data in ITEMS:
            base = {"choices": [], "answer_index": -1, "expected_output": "", "lines": [], "starter_code": "", "tests": "",
                    "reference_answer": "", "rubric": [], "explanation": ""}
            db.add(Item(topic_id="py-running-code", level=level, kind=kind, prompt=prompt, data={**base, **data}, model="dev-seed"))
    print(f"Seeded demo lesson and {len(ITEMS)} items into {settings.db_path}")


if __name__ == "__main__":
    main()
