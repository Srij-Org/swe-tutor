"""Claude through Claude Code, on the learner's own Claude subscription instead of API credits.

Settings → Claude's "Use my Claude subscription" (the `claude_backend` setting) routes `llm/client.py`'s
calls here. Each one runs the `claude` command in print mode, signed in to the learner's account
(`claude auth login`, which they run themselves), with the app's own system prompt, no tools, no
settings, hooks, plugins or MCP servers, and an empty working folder, so it is a plain answer and
nothing else. Structured replies use `--json-schema`; the answer is the result's
`structured_output`. Streaming reads `stream-json` text deltas.

The child never sees an API key (it would bill the API instead of the subscription), and only a
few run at once, so writing ahead doesn't spend a usage window in one go. When the subscription's
usage limit is reached, calls stop for a while (`limited_for`) and client.py falls back to the API
or pauses. The phone's deployment never comes here: Vercel has no Claude Code.
"""

import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

# Where the installer puts `claude`: the app, opened from Finder, gets a minimal PATH.
CANDIDATES = ("~/.local/bin/claude", "~/.claude/local/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude")
CLI_ENV = "TUTOR_CLAUDE_CLI"  # a path to a different `claude` (tests use a fake one)
# Anything that would make the child bill the API or another provider instead of the subscription.
STRIPPED_ENV = (
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
)
TIMEOUT = 600  # seconds: a whole batch of questions can take a few minutes
CONCURRENCY = 2
LIMIT_COOLDOWN = 15 * 60  # seconds without trying after the usage limit is reached

_slots = threading.BoundedSemaphore(CONCURRENCY)
_lock = threading.Lock()
_limited_until = 0.0


class Unavailable(Exception):
    """The subscription can't answer right now: client.py may use the API instead."""


class NotInstalled(Unavailable):
    pass


class NotSignedIn(Unavailable):
    pass


class UsageLimit(Unavailable):
    pass


class Refusal(Exception):
    pass


class CallFailed(Exception):
    """Claude Code answered with an error that the API wouldn't avoid (or a malformed reply)."""


def binary() -> str | None:
    override = os.environ.get(CLI_ENV)
    if override:
        return override if Path(override).is_file() else None
    found = shutil.which("claude")
    if found:
        return found
    for c in CANDIDATES:
        p = Path(c).expanduser()
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return None


def _env() -> dict[str, str]:
    return {k: v for k, v in os.environ.items() if k not in STRIPPED_ENV}


def limited_for() -> float:
    """Seconds left before the subscription is tried again after its usage limit."""
    with _lock:
        return max(0.0, _limited_until - time.monotonic())


def _mark_limited() -> None:
    global _limited_until
    with _lock:
        _limited_until = time.monotonic() + LIMIT_COOLDOWN


def reset() -> None:
    """Try the subscription again at once (tests; switching the setting on)."""
    global _limited_until
    with _lock:
        _limited_until = 0.0


def status() -> dict[str, Any]:
    """Is Claude Code installed and signed in? For the Settings page."""
    path = binary()
    out: dict[str, Any] = {
        "installed": path is not None,
        "signed_in": False,
        "method": None,
        "limited_minutes": round(limited_for() / 60),
    }
    if path is None:
        return out
    try:
        run = subprocess.run(
            [path, "auth", "status"], capture_output=True, text=True, timeout=20, env=_env(), stdin=subprocess.DEVNULL
        )
        data = json.loads(run.stdout or "{}")
    except (OSError, subprocess.SubprocessError, ValueError):
        return out
    out["signed_in"] = bool(data.get("loggedIn"))
    out["method"] = data.get("authMethod")
    return out


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    parts = []
    for block in content or []:
        if isinstance(block, dict) and block.get("type") == "text":
            parts.append(str(block.get("text", "")))
        elif getattr(block, "type", None) == "text":
            parts.append(str(block.text))
    return "\n".join(parts)


def prompt_of(messages: list[dict[str, Any]]) -> str:
    """One prompt from a conversation: a single message as it is, a longer one as a transcript."""
    turns = [(m["role"], _text(m["content"])) for m in messages]
    if len(turns) == 1:
        return turns[0][1]
    lines = [
        "The conversation so far, oldest first. Reply as the assistant to the last user message: "
        "write the reply only, without a role tag.",
        "",
    ]
    lines += [f"<{role}>\n{text}\n</{role}>" for role, text in turns]
    return "\n".join(lines)


def _args(path: str, model: str, effort: str, system_file: Path, schema: dict | None, stream: bool) -> list[str]:
    args = [
        path,
        "-p",
        "--model",
        model,
        "--effort",
        effort,
        "--system-prompt-file",
        str(system_file),
        "--tools",
        "",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--no-session-persistence",
        "--disable-slash-commands",
    ]
    if stream:
        args += ["--output-format", "stream-json", "--verbose", "--include-partial-messages"]
    else:
        args += ["--output-format", "json"]
    if schema is not None:
        args += ["--json-schema", json.dumps(schema)]
    return args


def _ready() -> str:
    path = binary()
    if path is None:
        raise NotInstalled("Claude Code isn't installed on this computer.")
    if limited_for() > 0:
        raise UsageLimit(
            f"Your Claude usage limit was reached; trying again in about {max(1, round(limited_for() / 60))} minutes."
        )
    return path


def check(result: dict[str, Any]) -> None:
    """Raise for a result that isn't an answer."""
    text = str(result.get("result") or "")
    if result.get("stop_reason") == "refusal":
        raise Refusal(text or "the request was declined")
    if not result.get("is_error") and result.get("subtype", "success") == "success":
        return
    low = text.lower()
    status = result.get("api_error_status")
    if status == 429 or any(s in low for s in ("usage limit", "hit your limit", "limit reached", "rate limit")):
        _mark_limited()
        raise UsageLimit(text or "Your Claude usage limit was reached.")
    if status in (401, 403) or any(s in low for s in ("authenticate", "not logged in", "log in", "/login")):
        raise NotSignedIn(text or "Claude Code isn't signed in.")
    errors = "; ".join(result.get("errors") or [])
    raise CallFailed(text or errors or str(result.get("terminal_reason") or result.get("subtype") or "no reply"))


def _last_result(stdout: str) -> dict[str, Any] | None:
    for line in reversed(stdout.strip().splitlines()):
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict) and data.get("type") == "result":
            return data
    return None


def run(
    model: str, effort: str, system: str, messages: list[dict[str, Any]], schema: dict | None = None
) -> dict[str, Any]:
    """One answer: the result object (its `result` text, `structured_output` and `usage`)."""
    path = _ready()
    with _slots, tempfile.TemporaryDirectory(prefix="swe-tutor-claude-") as cwd:
        system_file = Path(cwd) / "system.md"
        system_file.write_text(system, encoding="utf-8", newline="\n")
        try:
            done = subprocess.run(
                _args(path, model, effort, system_file, schema, stream=False),
                input=prompt_of(messages),
                capture_output=True,
                text=True,
                timeout=TIMEOUT,
                cwd=cwd,
                env=_env(),
            )
        except subprocess.TimeoutExpired as e:
            raise CallFailed("Claude Code took too long to answer.") from e
        except OSError as e:
            raise NotInstalled(f"Claude Code couldn't be started: {e}") from e
    result = _last_result(done.stdout)
    if result is None:
        raise CallFailed((done.stderr or "Claude Code gave no answer.").strip()[:500])
    check(result)
    return result


def structured(
    model: str, effort: str, system: str, messages: list[dict[str, Any]], schema: dict
) -> tuple[Any, dict[str, Any]]:
    result = run(model, effort, system, messages, schema)
    if result.get("structured_output") is None:
        raise CallFailed("Claude's reply was cut off or malformed. Try again.")
    return result["structured_output"], result


def stream(
    model: str, effort: str, system: str, messages: list[dict[str, Any]], done: list[dict[str, Any]] | None = None
) -> Iterator[str]:
    """Text as it arrives. The final result object is appended to `done`."""
    path = _ready()
    with _slots, tempfile.TemporaryDirectory(prefix="swe-tutor-claude-") as cwd:
        system_file = Path(cwd) / "system.md"
        system_file.write_text(system, encoding="utf-8", newline="\n")
        try:
            proc = subprocess.Popen(
                _args(path, model, effort, system_file, None, stream=True),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                cwd=cwd,
                env=_env(),
            )
        except OSError as e:
            raise NotInstalled(f"Claude Code couldn't be started: {e}") from e
        timer = threading.Timer(TIMEOUT, proc.kill)
        timer.start()
        result: dict[str, Any] | None = None
        try:
            assert proc.stdin is not None and proc.stdout is not None
            proc.stdin.write(prompt_of(messages))
            proc.stdin.close()
            for line in proc.stdout:
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if event.get("type") == "result":
                    result = event
                elif event.get("type") == "stream_event":
                    delta = (event.get("event") or {}).get("delta") or {}
                    if delta.get("type") == "text_delta" and delta.get("text"):
                        yield delta["text"]
            proc.wait()
        finally:
            timer.cancel()
            if proc.poll() is None:  # the reader stopped early
                proc.kill()
                proc.wait()
    if result is None:
        raise CallFailed("Claude Code stopped before it finished answering.")
    check(result)
    if done is not None:
        done.append(result)
