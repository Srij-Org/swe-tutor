import anthropic
import httpx2
import pytest

from swe_tutor.config import get_settings
from swe_tutor.llm.client import LLMError, NoAPIKey, NoCredits, friendly_error


def _err(cls, status, message):
    response = httpx2.Response(status, request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages"))
    body = {"type": "error", "error": {"type": "invalid_request_error", "message": message}}
    return cls(f"Error code: {status} - {body}", response=response, body=body)


def test_no_credits_gets_an_actionable_message():
    e = friendly_error(_err(anthropic.BadRequestError, 400, "Your credit balance is too low to access the Anthropic API."))
    assert isinstance(e, NoCredits)
    assert "Billing" in str(e) and "{" not in str(e)


def test_bad_request_shows_the_api_message_not_raw_json():
    e = friendly_error(_err(anthropic.BadRequestError, 400, "max_tokens: too large"))
    assert type(e) is LLMError
    assert str(e) == "Claude API rejected the request: max_tokens: too large"


@pytest.mark.parametrize("mode,fix", [("local", "Paste a working key in Settings → Claude."), ("cloud", "in Vercel, then redeploy.")])
def test_a_rejected_key_says_where_a_new_one_goes(monkeypatch, mode, fix):
    """The phone has no Settings: its key is one of its deployment's variables."""
    monkeypatch.setenv("TUTOR_MODE", mode)
    get_settings.cache_clear()
    e = friendly_error(_err(anthropic.AuthenticationError, 401, "invalid x-api-key"))
    assert isinstance(e, NoAPIKey) and str(e).endswith(fix)
