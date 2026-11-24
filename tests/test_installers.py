"""The installers (START-HERE.md) agree with each other and with CI: one list of pinned tool versions
and checksums (scripts/tools.lock), read by install.sh (Mac, Linux) and install.ps1 (Windows).
The Windows installer itself runs in CI (.github/workflows/test.yml, windows-install)."""

import re
import struct

from swe_tutor.config import PROJECT_ROOT

SCRIPTS = PROJECT_ROOT / "scripts"
SHA256 = re.compile(r"\b[0-9a-f]{64}\b")


def lock() -> dict[str, str]:
    out = {}
    for line in (SCRIPTS / "tools.lock").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            key, value = line.split("=", 1)
            out[key.strip()] = value.strip()
    return out


def test_every_download_the_installers_make_has_a_checksum():
    tools = lock()
    uv, node = tools["uv"], tools["node"]
    wanted = [
        f"uv-{t}.tar.gz"
        for t in (
            "aarch64-apple-darwin",
            "x86_64-apple-darwin",
            "x86_64-unknown-linux-gnu",
            "aarch64-unknown-linux-gnu",
        )
    ]
    wanted += [f"uv-{t}.zip" for t in ("x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc")]
    wanted += [f"node-v{node}-{p}.tar.gz" for p in ("darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64")]
    wanted += [f"node-v{node}-{p}.zip" for p in ("win-x64", "win-arm64")]
    assert re.fullmatch(r"\d+\.\d+\.\d+", uv) and re.fullmatch(r"\d+\.\d+\.\d+", node)
    for name in wanted:
        assert SHA256.fullmatch(tools.get(name, "")), f"tools.lock: no sha256 for {name}"
    assert not set(tools) - set(wanted) - {"uv", "node"}, "tools.lock has entries no installer uses"


def test_versions_and_checksums_live_only_in_the_lock():
    for name in ("install.sh", "install.ps1"):
        text = (SCRIPTS / name).read_text(encoding="utf-8")
        assert "tools.lock" in text
        assert not SHA256.search(text), f"{name} has its own checksum: put it in scripts/tools.lock"
        assert lock()["uv"] not in text and lock()["node"] not in text, f"{name} pins a version itself"


def test_ci_uses_the_installers_node():
    workflow = (PROJECT_ROOT / ".github" / "workflows" / "test.yml").read_text(encoding="utf-8")
    assert set(re.findall(r"node-version: ([\d.]+)", workflow)) == {lock()["node"]}


def test_ci_runs_macos_and_windows_for_every_file_that_branches_on_the_platform():
    """CI runs Linux alone unless a change touches platform-specific code (macOS minutes count ten
    times): a file that starts branching on the platform must join the workflow's list."""
    workflow = (PROJECT_ROOT / ".github" / "workflows" / "test.yml").read_text(encoding="utf-8")
    listed = re.compile(re.search(r"grep -qE '(\^\(.*?\))'", workflow).group(1))
    branches = re.compile(r"sys\.platform|os\.name\b|platform\.system|darwin|sandbox-exec")
    files = [*(PROJECT_ROOT / "src").rglob("*.py"), *SCRIPTS.glob("*")]
    missing = [str(f.relative_to(PROJECT_ROOT)) for f in files
               if f.is_file() and branches.search(f.read_text(encoding="utf-8", errors="ignore"))
               and not listed.match(str(f.relative_to(PROJECT_ROOT)).replace("\\", "/"))]
    assert missing == [], f"add these to the platform list in .github/workflows/test.yml: {missing}"


def test_windows_scripts_are_plain_ascii():
    # Windows PowerShell 5.1 reads a file without a byte-order mark in the legacy code page.
    for path in [*SCRIPTS.glob("*.ps1"), PROJECT_ROOT / "Install SWE Tutor.cmd"]:
        data = path.read_bytes()
        assert data.isascii(), f"{path.name} has a non-ASCII character"


def test_the_windows_icon_holds_every_size():
    from importlib.util import module_from_spec, spec_from_file_location

    spec = spec_from_file_location("png_to_ico", SCRIPTS / "png_to_ico.py")
    assert spec is not None and spec.loader is not None
    png_to_ico = module_from_spec(spec)
    spec.loader.exec_module(png_to_ico)
    data = (SCRIPTS / "icon.ico").read_bytes()
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    sizes = [data[6 + 16 * i] or 256 for i in range(count)]
    assert (reserved, kind) == (0, 1) and sizes == [16, 32, 48, 256]
    # The packer round-trips: one 1x1 PNG in, a one-entry icon out.
    one = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + struct.pack(">II", 1, 1) + b"\x08\x06\x00\x00\x00"
    assert png_to_ico.pack([one])[:6] == struct.pack("<HHH", 0, 1, 1)
