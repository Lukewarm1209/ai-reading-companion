#!/usr/bin/env python3
"""Generate Tauri v2 8-bit RGBA PNG, Windows ICO, and macOS ICNS icons from project assets."""

from __future__ import annotations

import shutil
import struct
import subprocess
import sys
import zlib
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SRC_PNG = ROOT_DIR / "assets" / "ai-reader-icon.png"
SRC_ICO = ROOT_DIR / "assets" / "ai-reader.ico"
OUT_DIR = ROOT_DIR / "src-tauri" / "icons"

PNG_SIG = b"\x89PNG\r\n\x1a\n"


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def _paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def _decode_png_to_rgba(png_path: Path) -> tuple[int, int, bytes]:
    """Decode an 8-bit non-interlaced RGB or RGBA PNG into raw RGBA bytes using pure stdlib."""
    raw = png_path.read_bytes()
    if not raw.startswith(PNG_SIG):
        raise ValueError(f"Not a valid PNG file: {png_path}")
    pos = 8
    width = height = bit_depth = color_type = 0
    idat_parts: list[bytes] = []
    while pos < len(raw):
        length = struct.unpack(">I", raw[pos : pos + 4])[0]
        ctype = raw[pos + 4 : pos + 8]
        cdata = raw[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", cdata)
            if bit_depth != 8 or interlace != 0 or color_type not in (2, 6):
                raise ValueError(f"Unsupported PNG format (depth={bit_depth}, type={color_type}, interlace={interlace})")
        elif ctype == b"IDAT":
            idat_parts.append(cdata)
        elif ctype == b"IEND":
            break

    bpp = 4 if color_type == 6 else 3
    stride = width * bpp
    decompressed = zlib.decompress(b"".join(idat_parts))
    prev = bytearray(stride)
    out = bytearray(width * height * 4)
    src_off = 0
    dst_off = 0
    for _ in range(height):
        flt = decompressed[src_off]
        src_off += 1
        row = bytearray(decompressed[src_off : src_off + stride])
        src_off += stride
        if flt == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 0xFF
        elif flt == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 0xFF
        elif flt == 3:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif flt == 4:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                up = prev[i]
                up_left = prev[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + _paeth_predictor(left, up, up_left)) & 0xFF
        prev = row
        if bpp == 4:
            out[dst_off : dst_off + width * 4] = row
            dst_off += width * 4
        else:
            for x in range(width):
                r, g, b = row[x * 3], row[x * 3 + 1], row[x * 3 + 2]
                out[dst_off] = r
                out[dst_off + 1] = g
                out[dst_off + 2] = b
                out[dst_off + 3] = 255
                dst_off += 4
    return width, height, bytes(out)


def _encode_rgba_png(width: int, height: int, rgba: bytes) -> bytes:
    """Encode raw RGBA bytes as a strict 8-bit RGBA (color_type=6) PNG."""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    stride = width * 4
    scanlines = bytearray()
    for y in range(height):
        scanlines.append(0)
        scanlines.extend(rgba[y * stride : (y + 1) * stride])
    idat = zlib.compress(bytes(scanlines), level=9)
    return PNG_SIG + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def _ensure_rgba_png(png_path: Path) -> None:
    """Verify png_path is 8-bit RGBA (color_type=6); convert in place if RGB."""
    raw = png_path.read_bytes()
    if not raw.startswith(PNG_SIG) or len(raw) < 26:
        raise ValueError(f"Invalid PNG file: {png_path}")
    bit_depth, color_type = raw[24], raw[25]
    if bit_depth == 8 and color_type == 6:
        return
    w, h, rgba = _decode_png_to_rgba(png_path)
    png_path.write_bytes(_encode_rgba_png(w, h, rgba))


def _resize_with_windows_dotnet(src: Path, targets: list[tuple[Path, int]]) -> bool:
    """Resize PNG cleanly using .NET System.Drawing.Bitmap (32bppArgb) on Windows."""
    if sys.platform != "win32":
        return False
    pairs = ";".join(f"{size}|{dst}" for dst, size in targets)
    ps_code = r"""
param([string]$SrcPath, [string]$Pairs)
Add-Type -AssemblyName System.Drawing
$orig = [System.Drawing.Image]::FromFile($SrcPath)
try {
    foreach ($entry in ($Pairs -split ';')) {
        if (-not $entry) { continue }
        $parts = $entry -split '\|', 2
        $sz = [int]$parts[0]
        $outPath = $parts[1]
        $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
                $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
                $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $g.Clear([System.Drawing.Color]::Transparent)
                $g.DrawImage($orig, 0, 0, $sz, $sz)
            } finally { $g.Dispose() }
            $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally { $bmp.Dispose() }
    }
} finally { $orig.Dispose() }
"""
    proc = subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_code, str(src), pairs],
        capture_output=True,
        text=True,
        timeout=30,
    )
    return proc.returncode == 0


def _resize_with_macos_sips(src: Path, targets: list[tuple[Path, int]]) -> bool:
    """Resize PNG cleanly using native macOS sips."""
    if sys.platform != "darwin" or not shutil.which("sips"):
        return False
    for dst, size in targets:
        res = subprocess.run(
            ["sips", "-z", str(size), str(size), "-s", "format", "png", str(src), "--out", str(dst)],
            capture_output=True,
            timeout=20,
        )
        if res.returncode != 0:
            return False
    return True


def _resize_pure_python_rgba(src: Path, targets: list[tuple[Path, int]]) -> None:
    """Portable pure-Python box/bilinear RGBA resizer fallback."""
    sw, sh, sbytes = _decode_png_to_rgba(src)
    for dst, size in targets:
        out = bytearray(size * size * 4)
        for dy in range(size):
            sy = min(sh - 1, int((dy + 0.5) * sh / size))
            for dx in range(size):
                sx = min(sw - 1, int((dx + 0.5) * sw / size))
                si = (sy * sw + sx) * 4
                di = (dy * size + dx) * 4
                out[di : di + 4] = sbytes[si : si + 4]
        dst.write_bytes(_encode_rgba_png(size, size, bytes(out)))


def _write_icns(icns_path: Path, png_128: Path, png_256: Path, png_512: Path) -> None:
    """Assemble a valid Apple ICNS container embedding 128, 256, and 512 PNG icon blocks."""
    chunks: list[bytes] = []
    for ostype, path in ((b"ic07", png_128), (b"ic08", png_256), (b"ic09", png_512)):
        data = path.read_bytes()
        chunks.append(ostype + struct.pack(">I", len(data) + 8) + data)
    body = b"".join(chunks)
    icns_path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)


def generate_icons() -> None:
    """Generate all required Tauri v2 icon assets in src-tauri/icons/."""
    if not SRC_PNG.is_file():
        raise FileNotFoundError(f"Missing source PNG icon: {SRC_PNG}")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    targets = [
        (OUT_DIR / "32x32.png", 32),
        (OUT_DIR / "128x128.png", 128),
        (OUT_DIR / "128x128@2x.png", 256),
        (OUT_DIR / "icon.png", 512),
    ]
    if not (_resize_with_windows_dotnet(SRC_PNG, targets) or _resize_with_macos_sips(SRC_PNG, targets)):
        _resize_pure_python_rgba(SRC_PNG, targets)

    for dst, _ in targets:
        _ensure_rgba_png(dst)

    if SRC_ICO.is_file():
        shutil.copyfile(SRC_ICO, OUT_DIR / "icon.ico")
    else:
        raise FileNotFoundError(f"Missing source ICO icon: {SRC_ICO}")

    _write_icns(
        OUT_DIR / "icon.icns",
        OUT_DIR / "128x128.png",
        OUT_DIR / "128x128@2x.png",
        OUT_DIR / "icon.png",
    )
    print(f"TAURI_ICONS_OK dir={OUT_DIR}")


if __name__ == "__main__":
    generate_icons()
