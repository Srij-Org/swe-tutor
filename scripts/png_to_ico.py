"""Pack square PNGs into one Windows .ico (each image stored as PNG, which Windows Vista and later read).

    python3 scripts/png_to_ico.py out.ico icon-16.png icon-32.png icon-48.png icon-256.png

scripts/make_icons.sh runs it to make scripts/icon.ico (the Start menu and Desktop shortcuts' icon)
from scripts/icon.svg, so Windows needs nothing to draw it. Standard library only.
"""

import struct
import sys
from pathlib import Path


def png_size(data: bytes) -> tuple[int, int]:
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    return struct.unpack(">II", data[16:24])


def pack(pngs: list[bytes]) -> bytes:
    header = struct.pack("<HHH", 0, 1, len(pngs))  # reserved, type 1 (icon), count
    entries, offset = b"", 6 + 16 * len(pngs)
    for data in pngs:
        w, h = png_size(data)
        # Width and height 0 mean 256; colour count 0, reserved 0, planes 1, 32 bits per pixel.
        entries += struct.pack("<BBBBHHII", w % 256, h % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    return header + entries + b"".join(pngs)


def main(out: str, *pngs: str) -> None:
    Path(out).write_bytes(pack([Path(p).read_bytes() for p in pngs]))


if __name__ == "__main__":
    main(*sys.argv[1:])
