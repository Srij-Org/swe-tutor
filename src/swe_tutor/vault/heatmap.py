"""The study heatmap on each dashboard: minutes studied per day as a calendar, drawn as an SVG the
dashboard embeds (no plugin needed). Columns are weeks, Monday at the top; a day's cell is lit on
the app's ember ramp, from dim red for a short day to bright orange for two hours or more, and
days with no study are outlined only. Its colours are fixed (an embedded image can't read the
theme), chosen to read on light and dark themes alike."""

from collections.abc import Callable
from datetime import date, timedelta

WEEKS = 26
CELL, GAP = 12, 3
LEFT, TOP = 30, 16  # room for the day and month labels
# (at least this many minutes, colour): the ember ramp (frontend/src/index.css --lvl-*), stopping at orange.
LEVELS = [(1, "#7a2410"), (30, "#a3290f"), (60, "#d4421a"), (120, "#ff8a2b")]
EMPTY = 'fill="none" stroke="#8a8580" stroke-opacity="0.35"'
LABEL = 'fill="#8a8580" font-family="system-ui, sans-serif" font-size="9"'
LABEL_WEEKS = 3  # columns a month's name needs


def colour(minutes: int) -> str | None:
    """The cell colour for a day's minutes; None for a day without study."""
    lit = [c for at_least, c in LEVELS if minutes >= at_least]
    return lit[-1] if lit else None


def svg(minutes_by_day: dict[date, int], today: date, describe: Callable[[int], str] = lambda m: f"{m} min") -> str:
    """The last WEEKS weeks up to today, ending with this week's column."""
    start = today - timedelta(days=today.weekday(), weeks=WEEKS - 1)  # a Monday
    step = CELL + GAP
    width, height = LEFT + WEEKS * step, TOP + 7 * step
    total = sum(m for d, m in minutes_by_day.items() if start <= d <= today)
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" '
        f'role="img" aria-label="Study time per day over the last {WEEKS} weeks: {describe(total)} in all">'
    ]
    for row, name in ((0, "Mon"), (2, "Wed"), (4, "Fri")):
        out.append(f'<text x="0" y="{TOP + row * step + CELL - 2}" {LABEL}>{name}</text>')
    # A month's label above its first week, when it has room before the next one (or the edge).
    firsts = [w for w in range(WEEKS) if w == 0 or (start + timedelta(weeks=w)).month != (start + timedelta(weeks=w - 1)).month]
    for w, after in zip(firsts, [*firsts[1:], WEEKS + 1], strict=True):
        if after - w >= LABEL_WEEKS:
            out.append(f'<text x="{LEFT + w * step}" y="{TOP - 5}" {LABEL}>{start + timedelta(weeks=w):%b}</text>')
    for week in range(WEEKS):
        monday = start + timedelta(weeks=week)
        x = LEFT + week * step
        for row in range(7):
            day = monday + timedelta(days=row)
            if day > today:
                break
            y = TOP + row * step
            fill = colour(minutes_by_day.get(day, 0))
            paint = f'fill="{fill}"' if fill else EMPTY
            out.append(f'<rect x="{x}" y="{y}" width="{CELL}" height="{CELL}" rx="2" {paint}/>')
    out.append("</svg>")
    return "\n".join(out) + "\n"
