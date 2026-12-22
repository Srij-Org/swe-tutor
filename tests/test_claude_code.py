"""Claude through Claude Code on the learner's subscription (llm/claude_code.py, `claude_backend`):
structured answers, conversations and streams come from the `claude` command (a fake one here),
never the API; the child never sees an API key; a usage limit falls back to the API when allowed,
else pauses; refusals and signing out say what to do; the phone always uses the API."""

import json
import os
import stat
import sys
from contextvars import copy_context
from types import SimpleNamespace

import pytest
from pydantic import BaseModel
from sqlalchemy import select

from swe_tutor import scope
from swe_tutor.config import get_settings
from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.db.models import LLMCall
from swe_tutor.db.settings_store import DEFAULTS, set_setting
from swe_tutor.llm import claude_code
from swe_tutor.llm.client import (
    LLMError,
    NoAPIKey,
    RateLimited,
    Refused,
    SubscriptionUnavailable,
    claude_ready,
    llm,
)

FAKE = """#!{python}
import json, os, sys
args = sys.argv[1:]
mode = os.environ.get("FAKE_CLAUDE_MODE", "ok")
auth = args[:2] == ["auth", "status"]
stdin = "" if auth else sys.stdin.read()
system = open(args[args.index("--system-prompt-file") + 1]).read() if "--system-prompt-file" in args else None
with open(os.environ["FAKE_CLAUDE_LOG"], "a") as f:
    f.write(json.dumps({{"args": args, "stdin": stdin, "system": system, "cwd": os.getcwd(),
                        "api_key": os.environ.get("ANTHROPIC_API_KEY")}}) + "\\n")
if auth:
    print(json.dumps({{"loggedIn": mode != "signed_out", "authMethod": "claude.ai"}}))
    sys.exit(0)
usage = {{"input_tokens": 120, "output_tokens": 30, "cache_read_input_tokens": 5, "cache_creation_input_tokens": 0}}
result = {{"type": "result", "subtype": "success", "is_error": False, "result": "Hello there.", "usage": usage,
          "stop_reason": "end_turn"}}
if mode == "signed_out":
    result.update(is_error=True, result="Failed to authenticate: OAuth session expired", terminal_reason="api_error")
elif mode == "limit":
    result.update(is_error=True, result="Claude AI usage limit reached", api_error_status=429)
elif mode == "refusal":
    result.update(is_error=True, stop_reason="refusal", result="I can't help with that.")
elif "--json-schema" in args:
    result["structured_output"] = json.loads(os.environ.get("FAKE_CLAUDE_OUTPUT", "null"))
if "stream-json" in args and mode == "ok":
    for part in ("Hello", " there."):
        delta = {{"type": "content_block_delta", "delta": {{"type": "text_delta", "text": part}}}}
        print(json.dumps({{"type": "stream_event", "event": delta}}))
print(json.dumps(result))
"""


class Answer(BaseModel):
    answer: str


@pytest.fixture
def cli(monkeypatch, tmp_path):
    """A fake `claude`, the subscription chosen, and a list of what each run was given."""
    script = tmp_path / "claude"
    script.write_text(FAKE.format(python=sys.executable))
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    log = tmp_path / "calls.jsonl"
    monkeypatch.setenv(claude_code.CLI_ENV, str(script))
    monkeypatch.setenv("FAKE_CLAUDE_LOG", str(log))
    monkeypatch.setenv("FAKE_CLAUDE_OUTPUT", json.dumps({"answer": "42"}))
    claude_code.reset()
    init_engine(":memory:")
    with session_scope() as db:
        set_setting(db, "claude_backend", "subscription")
    yield lambda: [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    claude_code.reset()


def _choose(**settings):
    with session_scope() as db:
        for k, v in settings.items():
            set_setting(db, k, v)


def _with_key(monkeypatch, key="sk-ant-test"):
    monkeypatch.setenv("ANTHROPIC_API_KEY", key)
    get_settings.cache_clear()
    llm.reset()


class FakeAPI:
    """The API client: records that it was used."""

    def __init__(self):
        self.calls = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(parse=self.parse))

    def parse(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            parsed_output=Answer(answer="from the API"), stop_reason="end_turn", usage=None, model=kwargs["model"]
        )


def test_a_structured_answer_comes_from_claude_code_not_the_api(cli, monkeypatch):
    _with_key(monkeypatch)  # a key in .env must not reach Claude Code: it would bill the API
    got = llm.structured("grade", "You mark answers.", "What is 6 x 7?", Answer)
    assert got == Answer(answer="42")
    [call] = cli()
    args = call["args"]
    assert args[args.index("--model") + 1] == DEFAULTS["models"]["grade"]  # the purpose's model, as in Settings
    assert args[args.index("--tools") + 1] == "" and "--json-schema" in args and "--bare" not in args
    assert args[args.index("--setting-sources") + 1] == ""  # no hooks, plugins or memory
    assert call["stdin"] == "What is 6 x 7?" and call["system"].startswith("You mark answers.")
    assert call["api_key"] is None and os.path.basename(call["cwd"]).startswith("swe-tutor-claude-")
    with session_scope() as db:
        [logged] = db.scalars(select(LLMCall)).all()
        assert logged.ok and logged.cost_usd == 0 and logged.input_tokens == 120 and logged.purpose == "grade"


def test_a_conversation_is_one_transcript_and_a_stream_arrives_in_pieces(cli):
    convo = [
        {"role": "user", "content": "Hi"},
        {"role": "assistant", "content": [{"type": "text", "text": "Hello!"}]},
        {"role": "user", "content": "Explain TCP."},
    ]
    assert llm.text("tutor", "You tutor.", convo).text == "Hello there."
    assert list(llm.stream("tutor", "You tutor.", convo)) == ["Hello", " there."]
    first, second = cli()
    for turn in ("<user>\nHi\n</user>", "<assistant>\nHello!\n</assistant>", "<user>\nExplain TCP.\n</user>"):
        assert turn in first["stdin"]
    assert "stream-json" in second["args"] and "--include-partial-messages" in second["args"]


def test_a_streamed_reply_is_logged_under_its_subject(cli):
    """Each piece is asked for in a context of its own, as the server does."""
    with scope.use("psychology"):
        pieces = llm.stream("tutor", "You tutor.", [{"role": "user", "content": "Explain memory."}])
        while copy_context().run(next, pieces, None):
            pass
    with session_scope() as db:
        assert db.scalars(select(LLMCall.subject_id)).all() == ["psychology"]


def test_at_the_usage_limit_it_uses_api_credits_when_allowed_and_waits_a_while(cli, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_MODE", "limit")
    _with_key(monkeypatch)
    api = FakeAPI()
    monkeypatch.setattr(llm, "_client", api)
    assert llm.structured("grade", "You mark answers.", "Q", Answer).answer == "from the API"
    assert claude_code.limited_for() > 0
    assert llm.structured("grade", "You mark answers.", "Q", Answer).answer == "from the API"
    assert len(cli()) == 1 and len(api.calls) == 2  # not tried again until the limit has had time to reset


def test_without_falling_back_the_usage_limit_pauses(cli, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_MODE", "limit")
    _with_key(monkeypatch)
    _choose(subscription_fallback=False)
    monkeypatch.setattr(llm, "_client", FakeAPI())
    with pytest.raises(RateLimited, match="API credits"):  # the writers pause on this, then try again
        llm.structured("grade", "You mark answers.", "Q", Answer)


def test_signed_out_says_how_to_sign_in_and_a_refusal_is_a_refusal(cli, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_MODE", "signed_out")  # and no API key to fall back on
    with pytest.raises(SubscriptionUnavailable, match="claude auth login"):
        llm.structured("grade", "You mark answers.", "Q", Answer)
    monkeypatch.setenv("FAKE_CLAUDE_MODE", "refusal")
    with pytest.raises(Refused):
        llm.text("tutor", "You tutor.", [{"role": "user", "content": "Q"}])
    assert claude_code.status()["signed_in"] is True  # the refusal mode's auth status says signed in
    monkeypatch.setenv("FAKE_CLAUDE_OUTPUT", json.dumps({"wrong": 1}))
    monkeypatch.setenv("FAKE_CLAUDE_MODE", "ok")
    with pytest.raises(LLMError, match="malformed"):
        llm.structured("grade", "You mark answers.", "Q", Answer)


def test_status_and_readiness(cli, monkeypatch):
    assert claude_code.status() == {"installed": True, "signed_in": True, "method": "claude.ai", "limited_minutes": 0}
    with session_scope() as db:
        assert claude_ready(db)  # no API key needed
        _choose(claude_backend="api")
    with session_scope() as db:
        assert not claude_ready(db)
    monkeypatch.setenv(claude_code.CLI_ENV, "/nowhere/claude")
    assert claude_code.status()["installed"] is False


def test_the_phone_always_uses_the_api(cli, monkeypatch):
    monkeypatch.setenv("TUTOR_MODE", "cloud")
    get_settings.cache_clear()
    with pytest.raises(NoAPIKey):
        llm.structured("grade", "You mark answers.", "Q", Answer)
    assert cli() == []


def test_web_searches_stay_on_the_api(cli, monkeypatch):
    """Resource finding reads search results from the API's message: the subscription has none."""
    with pytest.raises(NoAPIKey):
        llm.text(
            "resources",
            "Find resources.",
            [{"role": "user", "content": "Q"}],
            tools=[{"type": "web_search_20250305", "name": "web_search"}],
        )
    assert cli() == []


def test_the_macs_overnight_batch_waits_while_the_subscription_writes(cli, monkeypatch):
    from swe_tutor.llm import batch

    _with_key(monkeypatch)
    monkeypatch.setattr(batch, "build_requests", lambda *a, **k: pytest.fail("built a Mac batch"))
    assert batch._submit("mac") is None


def test_settings_check_the_backend(cli):
    from swe_tutor.api.meta import SettingsUpdate, update_settings

    with session_scope() as db, pytest.raises(ValueError):
        update_settings(SettingsUpdate(settings={"claude_backend": "pigeon"}), db)
    with session_scope() as db:
        out = update_settings(SettingsUpdate(settings={"claude_backend": "api", "subscription_fallback": False}), db)
        assert out["settings"]["claude_backend"] == "api" and out["settings"]["subscription_fallback"] is False
