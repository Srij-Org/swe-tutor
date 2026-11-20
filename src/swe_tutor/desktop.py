"""The few things that differ between a Mac, Windows and Linux desktop: opening a link in its app
(Obsidian) and finding the Documents folder. No imports from the rest of the app, so config can use it."""

import os
import subprocess
import sys
from pathlib import Path


def open_uri(uri: str, platform: str = sys.platform) -> None:
    """Open a URI (obsidian://...) in the app registered for it."""
    if platform == "win32":
        os.startfile(uri)  # type: ignore[attr-defined]  # Windows only
    elif platform == "darwin":
        subprocess.run(["open", uri], check=False)
    else:
        subprocess.run(["xdg-open", uri], check=False)


def documents_dir(platform: str = sys.platform) -> Path:
    """The Documents folder. On Windows it's often moved into OneDrive (Folder backup), so it's asked
    of Windows rather than assumed to be in the home folder."""
    if platform == "win32":
        found = _windows_documents()
        if found:
            return found
    return Path.home() / "Documents"


def _windows_documents() -> Path | None:
    try:
        import ctypes
        from ctypes import wintypes
        from uuid import UUID

        class GUID(ctypes.Structure):
            _fields_ = [
                ("Data1", wintypes.DWORD),
                ("Data2", wintypes.WORD),
                ("Data3", wintypes.WORD),
                ("Data4", ctypes.c_ubyte * 8),
            ]

        u = UUID("FDD39AD0-238F-46AF-ADB4-6C85480369C7")  # FOLDERID_Documents
        guid = GUID(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8)(*u.bytes[8:]))
        out = ctypes.c_wchar_p()
        shell32, ole32 = ctypes.WinDLL("shell32"), ctypes.WinDLL("ole32")
        if shell32.SHGetKnownFolderPath(ctypes.byref(guid), 0, None, ctypes.byref(out)) != 0:
            return None
        try:
            return Path(out.value) if out.value else None
        finally:
            ole32.CoTaskMemFree(out)
    except (OSError, AttributeError, ValueError):
        return None
