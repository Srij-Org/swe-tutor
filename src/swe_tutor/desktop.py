"""The few things that differ between a Mac, Windows and Linux desktop: opening a link in its app
(Obsidian), Obsidian's own list of vaults, and finding the Documents folder. No imports from the rest
of the app, so config can use it."""

import json
import os
import subprocess
import sys
from pathlib import Path

# Tests point this at a file of their own, so they never read the Obsidian list on this computer.
OBSIDIAN_CONFIG: Path | None = None


def obsidian_config_file(platform: str = sys.platform) -> Path:
    """Where Obsidian keeps the vaults it has opened (obsidian.json, in its config folder)."""
    if platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "obsidian" / "obsidian.json"
    if platform == "win32":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "obsidian" / "obsidian.json"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "obsidian" / "obsidian.json"


def _same_folder(a: Path, b: Path) -> bool:
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def obsidian_problem(vault: Path) -> str | None:
    """Why "Open in Obsidian" would fail: Obsidian finds a vault by name among the folders it has
    opened, so one it has never opened gives "Vault not found". None when it knows the folder, or when
    its list can't be read (not installed, or a format we don't know): then we say nothing."""
    try:
        data = json.loads((OBSIDIAN_CONFIG or obsidian_config_file()).read_text(encoding="utf-8"))
        known = [Path(v["path"]) for v in data["vaults"].values()]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    if any(_same_folder(k, vault) for k in known):
        return None
    return (
        f"Obsidian hasn't opened this folder as a vault yet, so \"Open in Obsidian\" can't find it. In "
        f"Obsidian choose Manage vaults → Open folder as vault and pick {vault}. A vault it shows with a "
        f"similar name in another folder is an older copy that the tutor no longer writes to."
    )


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
