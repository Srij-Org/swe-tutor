"""Find learning resources for a topic with Claude's web search, then verify every link."""

import logging
import re
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Resource
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import ResourceList

log = logging.getLogger(__name__)

WEB_SEARCH_TOOL = {"type": "web_search_20260209", "name": "web_search", "max_uses": 5}
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"


def _collect_urls(obj: Any, out: set[str]) -> None:
    """Every URL that appears anywhere in the search result blocks."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == "url" and isinstance(v, str):
                out.add(v.rstrip("/"))
            else:
                _collect_urls(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _collect_urls(v, out)


def _is_youtube(url: str) -> bool:
    host = urlparse(url).netloc.lower()
    return host.endswith("youtube.com") or host.endswith("youtu.be")


def check_url(url: str, client: httpx.Client) -> tuple[bool, dict[str, str]]:
    """(reachable, extra metadata). YouTube links are checked via the keyless oEmbed API."""
    try:
        if _is_youtube(url):
            r = client.get("https://www.youtube.com/oembed", params={"url": url, "format": "json"})
            if r.status_code == 200:
                data = r.json()
                return True, {"title": data.get("title", ""), "author": data.get("author_name", "")}
            return False, {}
        r = client.get(url)
        return r.status_code < 400, {}
    except httpx.HTTPError:
        return False, {}


def find_resources(db: Session, graph: Graph, topic_id: str, level: int) -> list[Resource]:
    topic = graph.topics[topic_id]
    existing = {r.url.rstrip("/") for r in db.scalars(select(Resource).where(Resource.topic_id == topic_id))}
    request = (
        f"Find learning resources for this topic.\n"
        f"Track: {graph.tracks[topic.track_id].name}\n"
        f"Topic: {topic.name} - {topic.summary}\n"
        f"Key concepts: {', '.join(topic.key_concepts)}\n"
        f"The learner is working toward depth L{level}: {topic.levels.get(str(level), '')}\n"
        + (f"Already in their library (don't repeat): {', '.join(sorted(existing))}\n" if existing else "")
    )
    result = llm.text("resources", prompts.RESOURCE_FINDER, [{"role": "user", "content": request}], tools=[WEB_SEARCH_TOOL],
                      topic=topic_id)
    seen: set[str] = set()
    _collect_urls([b.model_dump() for b in result.message.content if b.type != "text"], seen)
    if not result.text.strip():
        raise LLMError("The search didn't return any resources. Try again.")
    parsed = llm.structured("resources_extract", prompts.RESOURCE_EXTRACTOR, result.text, ResourceList, max_tokens=8000,
                            topic=topic_id)

    rows = []
    with httpx.Client(timeout=8.0, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as client:
        for r in parsed.resources:
            url = r.url.strip()
            key = url.rstrip("/")
            if not url.startswith(("http://", "https://")) or key in existing:
                continue
            ok, meta = check_url(url, client)
            from_search = key in seen
            if not ok and not from_search:
                log.info("dropping unverifiable resource %s", url)
                continue
            row = Resource(
                topic_id=topic_id, url=url, title=meta.get("title") or r.title, kind=r.kind, why=r.why,
                est_minutes=r.est_minutes or None, level=r.level, free=r.free,
                author=meta.get("author") or r.author, validated=ok,
            )
            db.add(row)
            rows.append(row)
            existing.add(key)
    db.flush()
    return rows


# ---------------------------------------------------------------- reading a resource


class _PageText(HTMLParser):
    """Visible text of a page, minus scripts, navigation and footers, plus its meta description."""

    SKIP = {"script", "style", "noscript", "svg", "nav", "header", "footer", "form", "button", "aside", "template"}
    BREAKS = {"p", "br", "li", "h1", "h2", "h3", "h4", "h5", "pre", "tr", "div", "section", "article"}

    def __init__(self) -> None:
        super().__init__()
        self.skipping = 0
        self.parts: list[str] = []
        self.description = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self.SKIP:
            self.skipping += 1
        elif tag == "meta":
            a = dict(attrs)
            if (a.get("name") or a.get("property")) in ("description", "og:description") and not self.description:
                self.description = a.get("content") or ""
        if tag in self.BREAKS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in self.SKIP and self.skipping:
            self.skipping -= 1

    def handle_data(self, data: str) -> None:
        if not self.skipping:
            self.parts.append(data)


def read_page(url: str, limit: int = 15_000) -> tuple[str, str]:
    """(description, readable text) of a resource's page; empty strings when it can't be read."""
    try:
        with httpx.Client(timeout=10.0, follow_redirects=True, headers={"User-Agent": USER_AGENT}) as client:
            r = client.get(url)
    except httpx.HTTPError:
        return "", ""
    if r.status_code >= 400 or "html" not in r.headers.get("content-type", ""):
        return "", ""
    parser = _PageText()
    try:
        parser.feed(r.text)
    except Exception:  # malformed HTML: use what was parsed
        pass
    lines = [re.sub(r"\s+", " ", line).strip() for line in "".join(parser.parts).splitlines()]
    text = "\n".join(line for line in lines if len(line) > 2)
    if _is_youtube(url):
        text = ""  # a video page's text is player chrome; the description is what's useful
    return parser.description.strip(), text[:limit]
