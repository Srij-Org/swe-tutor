"""The migrations this code knows, oldest first (tests/test_db_portability.py keeps it in step
with migrations/).

The phone's deployment never migrates (the Mac does), and doesn't ship Alembic's history, so it
checks the shared database's revision against this: an older one means the Mac hasn't run the
new code yet (the phone waits for it); a newer one means the phone is behind, which is fine as
long as migrations only ever add things.
"""

REVISIONS = (
    "c3c462469323", "3e4da94291d3", "22b9fdbddf74", "adb6cf5d637a", "c1564a936d9f", "9997b3c35b52",
    "9ed0a243c23c", "7f45e242b3c2", "e04fd8f69de7", "bed9f0d704e5", "6867ecd7bef2", "7dee702a664d",
    "5364b23e4b66", "a268638c48f9", "cc9cc543ae00", "3d635eb90f46", "957b55188fd4", "6a08c9d4906f", "3ce8df76a2af",
    "d57c9f707f4c", "1aba67a197fc", "fc7badce68a5", "2739e57a3767", "0ab6e073d4ea", "3d0039a416e2", "f22e035ce512", "e6943d7cadf7",
    "818122208c52", "f473a1edfe75", "7d98f1c34e09", "704ce35fbd17",
    "1275c7fbb4de", "ef3a95ef7b93", "325535947057", "0a08033aecc3", "b7d2f4a61c39",

)
HEAD = REVISIONS[-1]


def schema_state(revision: str | None) -> str:
    """current | behind (the database needs the Mac to migrate it) | ahead (newer than this code)."""
    if revision == HEAD:
        return "current"
    if revision is None or revision in REVISIONS:
        return "behind"
    return "ahead"
