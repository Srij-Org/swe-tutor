"""Sign-in for the phone's deployment: one password, then a signed cookie good for a year.

The deployment is on the public internet and spends your Claude credit, so every API call but
signing in needs the cookie (api/cloud.py checks it). The password is stored only as a scrypt
hash (scripts/hash_password.py makes one), the cookie is HttpOnly and signed with
TUTOR_SESSION_SECRET, and "Sign out everywhere" bumps a counter that every older cookie carries.
Wrong passwords are rate limited. The Mac's own app (on 127.0.0.1) has no sign-in.
"""

import base64
import hashlib
import hmac
import secrets
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from swe_tutor.config import get_settings
from swe_tutor.db.base import get_db
from swe_tutor.db.models import LoginAttempt
from swe_tutor.db.settings_store import get_setting, set_setting

router = APIRouter()

COOKIE = "__Host-tutor_session"
LIFETIME = timedelta(days=365)
# Failed sign-ins allowed: per address in a quarter of an hour, and from anywhere in a day.
MAX_FAILS_PER_IP = 5
FAIL_WINDOW = timedelta(minutes=15)
MAX_FAILS_PER_DAY = 20
SCRYPT = {"n": 2 ** 15, "r": 8, "p": 1}


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, maxmem=2 ** 26, dklen=32, **SCRYPT)
    return f"scrypt${SCRYPT['n']}${SCRYPT['r']}${SCRYPT['p']}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, encoded: str | None) -> bool:
    try:
        scheme, n, r, p, salt, digest = (encoded or "").split("$")
        if scheme != "scrypt":
            return False
        mine = hashlib.scrypt(password.encode(), salt=_unb64(salt), n=int(n), r=int(r), p=int(p),
                              maxmem=2 ** 26, dklen=len(_unb64(digest)))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(mine, _unb64(digest))


def _sign(payload: str) -> str:
    secret = get_settings().session_secret
    if not secret:
        raise RuntimeError("TUTOR_SESSION_SECRET isn't set")
    return _b64(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest())


def make_cookie(epoch: int, now: float | None = None) -> str:
    payload = f"v1.{int(now or time.time())}.{epoch}.{secrets.token_hex(6)}"
    return f"{payload}.{_sign(payload)}"


def cookie_valid(value: str | None, epoch: int, now: float | None = None) -> bool:
    """A cookie this deployment signed, less than a year old, from the current sign-in epoch."""
    try:
        version, issued, cookie_epoch, device, signature = (value or "").split(".")
    except ValueError:
        return False
    if version != "v1" or not hmac.compare_digest(signature, _sign(f"{version}.{issued}.{cookie_epoch}.{device}")):
        return False
    age = (now or time.time()) - int(issued)
    return 0 <= age < LIFETIME.total_seconds() and int(cookie_epoch) == epoch


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    return forwarded.split(",")[0].strip() or (request.client.host if request.client else "")


def _ip_hash(ip: str) -> str:
    return hashlib.sha256(f"{get_settings().session_secret}:{ip}".encode()).hexdigest()[:16]


def _too_many_failures(db: Session, ip_hash: str) -> bool:
    now = datetime.now(UTC)
    recent = db.scalar(select(func.count()).select_from(LoginAttempt).where(
        LoginAttempt.ip_hash == ip_hash, LoginAttempt.ok.is_(False), LoginAttempt.at >= now - FAIL_WINDOW))
    today = db.scalar(select(func.count()).select_from(LoginAttempt).where(
        LoginAttempt.ok.is_(False), LoginAttempt.at >= now - timedelta(days=1)))
    return recent >= MAX_FAILS_PER_IP or today >= MAX_FAILS_PER_DAY


def _set_cookie(response: Response, value: str) -> None:
    response.set_cookie(COOKIE, value, max_age=int(LIFETIME.total_seconds()), path="/", secure=True, httponly=True,
                        samesite="lax")


class Login(BaseModel):
    username: str = ""
    password: str


@router.post("/login")
def login(body: Login, request: Request, response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    settings = get_settings()
    ip_hash = _ip_hash(client_ip(request))
    if _too_many_failures(db, ip_hash):
        raise HTTPException(429, "Too many wrong passwords. Try again in a quarter of an hour.",
                            headers={"Retry-After": str(int(FAIL_WINDOW.total_seconds()))})
    ok = (hmac.compare_digest(body.username.strip().lower(), settings.auth_username.lower())
          and verify_password(body.password, settings.auth_password_hash))
    db.add(LoginAttempt(ip_hash=ip_hash, ok=ok))
    db.commit()
    if not ok:
        raise HTTPException(401, "That isn't the right username and password.")
    _set_cookie(response, make_cookie(int(get_setting(db, "auth_epoch") or 0)))
    return {"signed_in": True}


@router.post("/logout")
def logout(response: Response) -> dict[str, Any]:
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="lax")
    return {"signed_in": False}


@router.post("/logout-all")
def logout_all(response: Response, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Sign out every device: cookies from before this stop working."""
    set_setting(db, "auth_epoch", int(get_setting(db, "auth_epoch") or 0) + 1)
    response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="lax")
    return {"signed_in": False}


@router.get("/auth")
def auth_status(request: Request, db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"signed_in": cookie_valid(request.cookies.get(COOKIE), int(get_setting(db, "auth_epoch") or 0))}


def prune_attempts(db: Session, older_than: timedelta = timedelta(days=7)) -> None:
    from sqlalchemy import delete

    db.execute(delete(LoginAttempt).where(LoginAttempt.at < datetime.now(UTC) - older_than))
