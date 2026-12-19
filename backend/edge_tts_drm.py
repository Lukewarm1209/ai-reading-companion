"""Pure-stdlib Microsoft Edge TTS Sec-MS-GEC v2 token generator and clock-skew handler."""

from __future__ import annotations

import re
import secrets
import struct
import threading
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache

BASE_URL = "speech.platform.bing.com/consumer/speech/synthesize/readaloud"
TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
WSS_HOST = "speech.platform.bing.com"
WSS_PATH = f"/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={TRUSTED_CLIENT_TOKEN}"
VOICE_LIST_URL = f"https://{BASE_URL}/voices/list?trustedclienttoken={TRUSTED_CLIENT_TOKEN}"

DEFAULT_EDGE_VOICE = "en-GB-HollieNeural"
CHROMIUM_FULL_VERSION = "143.0.3650.75"
CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split(".", maxsplit=1)[0]
SEC_MS_GEC_VERSION = f"2-{CHROMIUM_FULL_VERSION}"

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    f"(KHTML, like Gecko) Chrome/{CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 "
    f"Edg/{CHROMIUM_MAJOR_VERSION}.0.0.0"
)

VOICE_HEADERS: dict[str, str] = {
    "Authority": WSS_HOST,
    "Sec-CH-UA": (
        f'" Not;A Brand";v="99", "Microsoft Edge";v="{CHROMIUM_MAJOR_VERSION}",'
        f' "Chromium";v="{CHROMIUM_MAJOR_VERSION}"'
    ),
    "Sec-CH-UA-Mobile": "?0",
    "Accept": "*/*",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Dest": "empty",
    "User-Agent": _USER_AGENT,
    "Accept-Encoding": "gzip, deflate",
    "Accept-Language": "en-US,en;q=0.9",
}

WSS_HEADERS: dict[str, str] = {
    "Pragma": "no-cache",
    "Cache-Control": "no-cache",
    "Origin": "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
    "User-Agent": _USER_AGENT,
    "Accept-Language": "en-US,en;q=0.9",
}

WIN_EPOCH = 11644473600
S_TO_NS = 1e9
_U32_MASK = 0xFFFFFFFF

_SHA256_INITIAL = (
    0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
    0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19,
)
_SHA256_STATE = (
    0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A,
    0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2,
)
_SHA256_SCHEDULE = (
    0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA,
    0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
    0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33,
    0xD258B060, 0x72766564,
)
_SHA256_ROUND_CONSTANTS = (
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
)
_SHA256_ADJUSTMENT = 0xC9DC06A7
_SHA256_BLOCK_CONSTANTS = (
    *_SHA256_ROUND_CONSTANTS[:14],
    _SHA256_ADJUSTMENT,
    *_SHA256_ROUND_CONSTANTS[15:],
)
_SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80
_SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0

_CS64_COEFFICIENTS = (
    (0xE82E91B1, 0xB32700D0), (0x44DE24C6, 0x88DFF51D),
    (0x3BEB65BC, 0x29514038), (0xC89C5933, 0xB328CBDF),
    (0x8D1EC211, 0xD405B4D5), (0x314EF5D5, 0x26E55F3C),
    (0xE92491B1, 0x607801C6), (0xF0A5B9D5, 0x82B2C1FB),
    (0x06064CF3, 0xFA51A3DA), (0xDA79FA60, 0x207CC464),
    (0xBED20560, 0x3C3C74F3), (0x89F9C9F8, 0xD2D14B61),
    (0x35FA38C6, 0xBB04A2C1), (0xCB49E3C6, 0xC5626167),
)
_CS64_FACTOR = 0x82893933
_CS64_ADJUSTMENT0 = 0xF2F90B1A
_CS64_ADJUSTMENT1 = 0x0B1A0000


def _rol16(value: int) -> int:
    """Rotate a 32-bit unsigned integer left by 16 bits."""
    value &= _U32_MASK
    return ((value << 16) | (value >> 16)) & _U32_MASK


def _words_le4_even(data: bytes) -> list[int]:
    """Split bytes into little-endian 32-bit words zero-padded to an even length."""
    padded = data + b"\x00" * ((-len(data)) % 4)
    if not padded:
        return []
    words = list(struct.unpack(f"<{len(padded) // 4}I", padded))
    if len(words) % 2:
        words.append(0)
    return words


def _sigma0(value: int) -> int:
    return ((value >> 7) ^ (value << 25) ^ (value >> 18) ^ (value << 14) ^ (value >> 3)) & _U32_MASK


def _sigma1(value: int) -> int:
    return ((value >> 17) ^ (value << 15) ^ (value >> 19) ^ (value << 13) ^ (value >> 10)) & _U32_MASK


def _sha256_rounds(state: tuple[int, ...], words: list[int], first_round: int = 0) -> tuple[int, ...]:
    """Execute salted SHA-256 compression rounds starting at first_round."""
    a, b, c, d, e, f, g, h = state
    mask = _U32_MASK
    constants = _SHA256_BLOCK_CONSTANTS if first_round == 14 else _SHA256_ROUND_CONSTANTS
    for idx in range(first_round, 64):
        rot_e = e * 0x100000001
        rot_a = a * 0x100000001
        t1 = (
            h
            + ((rot_e >> 6) ^ (rot_e >> 11) ^ (rot_e >> 25))
            + (g ^ (e & (f ^ g)))
            + constants[idx]
            + words[idx]
        )
        t2 = ((rot_a >> 2) ^ (rot_a >> 13) ^ (rot_a >> 22)) + ((a & b) | (c & (a | b)))
        a, b, c, d, e, f, g, h = (t1 + t2) & mask, a, b, c, (d + t1) & mask, e, f, g
    return a, b, c, d, e, f, g, h


def _expand_sha256_schedule(words: list[int], first_word: int = 16) -> None:
    """Expand a 16-word SHA-256 message block to 64 words in place."""
    mask = _U32_MASK
    for idx in range(first_word, 64):
        x, y = words[idx - 2], words[idx - 15]
        s1 = (x >> 17) ^ (x << 15) ^ (x >> 19) ^ (x << 13) ^ (x >> 10)
        s0 = (y >> 7) ^ (y << 25) ^ (y >> 18) ^ (y << 14) ^ (y >> 3)
        words.append((s1 + words[idx - 7] + s0 + words[idx - 16]) & mask)


@lru_cache(maxsize=4)
def _sha256_init(prefix7: bytes) -> tuple[int, ...]:
    """Compute the salted initial SHA-256 block state for the 7-byte token prefix."""
    mask = _U32_MASK
    words = [0] * 14 + [int.from_bytes(prefix7[:3], "big"), int.from_bytes(prefix7[3:7], "big")]
    for idx in range(16, 30):
        val = _SHA256_SCHEDULE[idx - 16]
        if idx - 2 >= 14:
            val += (_sigma1(words[idx - 2]) ^ _SHA256_SIGMA1_ADJUSTMENT) if idx == 16 else _sigma1(words[idx - 2])
        if idx - 7 >= 14:
            val += words[idx - 7]
        if idx - 15 >= 14:
            val += (_sigma0(words[idx - 15]) ^ _SHA256_SIGMA0_ADJUSTMENT) if idx == 29 else _sigma0(words[idx - 15])
        words.append(val & mask)
    words.append(
        (
            _sigma1(words[28])
            + words[23]
            + _sigma0(words[15])
            + words[14]
            + _SHA256_ADJUSTMENT
            - _SHA256_ROUND_CONSTANTS[14]
        )
        & mask
    )
    _expand_sha256_schedule(words, 31)
    working = _sha256_rounds(_SHA256_STATE, words, 14)
    return tuple((x + y) & mask for x, y in zip(_SHA256_INITIAL, working))


def _sha256_digest(data: bytes) -> bytes:
    """Compute the custom salted SHA-256 digest used by Sec-MS-GEC v2."""
    if len(data) < 7:
        raise ValueError("Token payload must contain at least seven bytes")
    mask = _U32_MASK
    total_len = 57 + len(data)
    padded = data[7:] + b"\x80" + b"\x00" * ((55 - total_len) % 64)
    padded += struct.pack(">Q", total_len * 8)
    state = _sha256_init(data[:7])
    for offset in range(0, len(padded), 64):
        words = list(struct.unpack(">16I", padded[offset : offset + 64]))
        _expand_sha256_schedule(words)
        working = _sha256_rounds(state, words)
        state = tuple((x + y) & mask for x, y in zip(state, working))
    return struct.pack(">8I", *state)


def _cs64_digest(data: bytes, digest: bytes) -> tuple[int, int]:
    """Compute the 64-bit CS64 companion checksum words for Sec-MS-GEC v2."""
    mask = _U32_MASK
    key_a, key_b = struct.unpack_from("<II", digest)
    key_a |= 1
    key_b |= 1
    factors = ((key_a * _CS64_FACTOR) & mask, (key_b * _CS64_FACTOR) & mask)
    terms = [(coeff * factors[idx % 2]) & mask for idx, (coeff, _) in enumerate(_CS64_COEFFICIENTS)]
    offsets = [offset for _, offset in _CS64_COEFFICIENTS]
    for idx, word in enumerate(_words_le4_even(b"\x00" + data)):
        term = word * (key_a if idx % 2 == 0 else key_b)
        offset = _rol16(word) * (0xEF0569FB if idx % 2 == 0 else 0xC31713DB)
        if idx == 0:
            term += _CS64_ADJUSTMENT0 * factors[0]
            offset += _CS64_ADJUSTMENT1
        terms.append(term & mask)
        offsets.append(offset & mask)
    swap_acc = swap_last = state = acc = 0
    for idx in range(0, len(terms), 2):
        x, y = terms[idx], terms[idx + 1]
        t = _rol16((offsets[idx] + x) & mask)
        q = (t * 0x76F50F34) & mask
        swap_acc += (_rol16(q) * 0xC3EFEA97 + q) & mask
        t = _rol16((offsets[idx + 1] + y) & mask)
        q = (t * 0x1881CE3C) & mask
        swap_last = (_rol16(q) * 0x35BD1EC9 + q) & mask
        swap_acc = (swap_acc + swap_last) & mask

        state = (state * key_a + x) & mask
        state = (_rol16(state) * 0xCF98B111) & mask
        state = (_rol16(state) * 0x87085B9F) & mask
        state = (_rol16(state) * 0x12CEB96D) & mask
        state = (_rol16(state) * 0x257E1D83) & mask
        acc += state
        t = (state * key_b + y) & mask
        t = (_rol16(t) * 0xA27416F5) & mask
        t = (_rol16(t) * 0xD38396FF) & mask
        state = (_rol16((_rol16(t) * 0x7C932B89) & mask) * 0xBFA49F69) & mask
        acc = (acc + state) & mask
    return swap_last ^ state, swap_acc ^ acc


@lru_cache(maxsize=8)
def _token_hash(data: bytes) -> tuple[str, str]:
    digest = _sha256_digest(data)
    cs64 = struct.pack("<II", *_cs64_digest(data, digest)).hex().upper()
    return cs64, digest.hex().upper()


def generate_sec_ms_gec_v2(unix_timestamp: float | None = None) -> str:
    """Generate a v2 Sec-MS-GEC token formatted as '<16-upper-hex>-<64-upper-hex>'."""
    ticks = EdgeDrm.get_unix_timestamp() if unix_timestamp is None else float(unix_timestamp)
    ticks += WIN_EPOCH
    ticks -= ticks % 300
    ticks *= S_TO_NS / 100
    payload = f"{ticks:.0f}{TRUSTED_CLIENT_TOKEN}".encode("ascii")
    cs64, sha256_hex = _token_hash(payload)
    return f"{cs64}-{sha256_hex}"


class EdgeDrm:
    """Thread-safe clock-skew tracker and MUID/Sec-MS-GEC generator for Edge TTS."""

    _lock = threading.Lock()
    _clock_skew_seconds: float = 0.0

    @classmethod
    def get_unix_timestamp(cls) -> float:
        with cls._lock:
            skew = cls._clock_skew_seconds
        return datetime.now(timezone.utc).timestamp() + skew

    @classmethod
    def adjust_clock_skew_from_date(cls, date_header: str | None) -> bool:
        """Adjust clock skew from a server RFC-2616 Date header after HTTP 403."""
        if not date_header:
            return False
        try:
            parsed = parsedate_to_datetime(date_header)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            server_ts = parsed.timestamp()
        except (TypeError, ValueError, OverflowError):
            return False
        with cls._lock:
            client_ts = datetime.now(timezone.utc).timestamp() + cls._clock_skew_seconds
            cls._clock_skew_seconds += server_ts - client_ts
        return True

    @classmethod
    def generate_sec_ms_gec(cls) -> str:
        return generate_sec_ms_gec_v2()

    @staticmethod
    def generate_muid() -> str:
        return secrets.token_hex(16).upper()


FALLBACK_NATURAL_VOICES: tuple[dict[str, str], ...] = (
    {"shortName": "en-GB-HollieNeural", "friendlyName": "Microsoft Hollie Online (Natural) - English (United Kingdom)", "locale": "en-GB", "gender": "Female"},
    {"shortName": "en-GB-OliverNeural", "friendlyName": "Microsoft Oliver Online (Natural) - English (United Kingdom)", "locale": "en-GB", "gender": "Male"},
    {"shortName": "en-GB-RyanNeural", "friendlyName": "Microsoft Ryan Online (Natural) - English (United Kingdom)", "locale": "en-GB", "gender": "Male"},
    {"shortName": "en-US-EmmaMultilingualNeural", "friendlyName": "Microsoft EmmaMultilingual Online (Natural) - English (United States)", "locale": "en-US", "gender": "Female"},
    {"shortName": "en-US-AriaNeural", "friendlyName": "Microsoft Aria Online (Natural) - English (United States)", "locale": "en-US", "gender": "Female"},
    {"shortName": "en-US-AndrewMultilingualNeural", "friendlyName": "Microsoft AndrewMultilingual Online (Natural) - English (United States)", "locale": "en-US", "gender": "Male"},
    {"shortName": "en-US-GuyNeural", "friendlyName": "Microsoft Guy Online (Natural) - English (United States)", "locale": "en-US", "gender": "Male"},
    {"shortName": "ja-JP-NanamiNeural", "friendlyName": "Microsoft Nanami Online (Natural) - Japanese (Japan)", "locale": "ja-JP", "gender": "Female"},
    {"shortName": "ja-JP-KeitaNeural", "friendlyName": "Microsoft Keita Online (Natural) - Japanese (Japan)", "locale": "ja-JP", "gender": "Male"},
    {"shortName": "fr-FR-YvetteNeural", "friendlyName": "Microsoft Yvette Online (Natural) - French (France)", "locale": "fr-FR", "gender": "Female"},
    {"shortName": "fr-FR-YvesNeural", "friendlyName": "Microsoft Yves Online (Natural) - French (France)", "locale": "fr-FR", "gender": "Male"},
    {"shortName": "de-DE-TanjaNeural", "friendlyName": "Microsoft Tanja Online (Natural) - German (Germany)", "locale": "de-DE", "gender": "Female"},
    {"shortName": "de-DE-ChristophNeural", "friendlyName": "Microsoft Christoph Online (Natural) - German (Germany)", "locale": "de-DE", "gender": "Male"},
    {"shortName": "es-ES-ElviraNeural", "friendlyName": "Microsoft Elvira Online (Natural) - Spanish (Spain)", "locale": "es-ES", "gender": "Female"},
    {"shortName": "es-ES-AlvaroNeural", "friendlyName": "Microsoft Alvaro Online (Natural) - Spanish (Spain)", "locale": "es-ES", "gender": "Male"},
    {"shortName": "ko-KR-SunHiNeural", "friendlyName": "Microsoft SunHi Online (Natural) - Korean (Korea)", "locale": "ko-KR", "gender": "Female"},
    {"shortName": "ko-KR-InJoonNeural", "friendlyName": "Microsoft InJoon Online (Natural) - Korean (Korea)", "locale": "ko-KR", "gender": "Male"},
    {"shortName": "zh-CN-XiaoxiaoNeural", "friendlyName": "Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)", "locale": "zh-CN", "gender": "Female"},
    {"shortName": "zh-CN-YunxiNeural", "friendlyName": "Microsoft Yunxi Online (Natural) - Chinese (Mainland)", "locale": "zh-CN", "gender": "Male"},
    {"shortName": "zh-CN-XiaoyiNeural", "friendlyName": "Microsoft Xiaoyi Online (Natural) - Chinese (Mainland)", "locale": "zh-CN", "gender": "Female"},
    {"shortName": "it-IT-IsabellaNeural", "friendlyName": "Microsoft Isabella Online (Natural) - Italian (Italy)", "locale": "it-IT", "gender": "Female"},
    {"shortName": "it-IT-DiegoNeural", "friendlyName": "Microsoft Diego Online (Natural) - Italian (Italy)", "locale": "it-IT", "gender": "Male"},
    {"shortName": "pt-BR-FranciscaNeural", "friendlyName": "Microsoft Francisca Online (Natural) - Portuguese (Brazil)", "locale": "pt-BR", "gender": "Female"},
    {"shortName": "pt-BR-AntonioNeural", "friendlyName": "Microsoft Antonio Online (Natural) - Portuguese (Brazil)", "locale": "pt-BR", "gender": "Male"},
    {"shortName": "ru-RU-SvetlanaNeural", "friendlyName": "Microsoft Svetlana Online (Natural) - Russian (Russia)", "locale": "ru-RU", "gender": "Female"},
    {"shortName": "ru-RU-DmitryNeural", "friendlyName": "Microsoft Dmitry Online (Natural) - Russian (Russia)", "locale": "ru-RU", "gender": "Male"},
    {"shortName": "ar-SA-ZariyahNeural", "friendlyName": "Microsoft Zariyah Online (Natural) - Arabic (Saudi Arabia)", "locale": "ar-SA", "gender": "Female"},
    {"shortName": "ar-SA-HamedNeural", "friendlyName": "Microsoft Hamed Online (Natural) - Arabic (Saudi Arabia)", "locale": "ar-SA", "gender": "Male"},
)

LANG_DEFAULT_VOICES: dict[str, str] = {
    "en-gb": "en-GB-HollieNeural", "en-us": "en-US-EmmaMultilingualNeural", "en": "en-GB-HollieNeural",
    "ja-jp": "ja-JP-NanamiNeural", "ja": "ja-JP-NanamiNeural",
    "fr-fr": "fr-FR-YvetteNeural", "fr": "fr-FR-YvetteNeural",
    "de-de": "de-DE-TanjaNeural", "de": "de-DE-TanjaNeural",
    "es-es": "es-ES-ElviraNeural", "es": "es-ES-ElviraNeural",
    "ko-kr": "ko-KR-SunHiNeural", "ko": "ko-KR-SunHiNeural",
    "zh-cn": "zh-CN-XiaoxiaoNeural", "zh": "zh-CN-XiaoxiaoNeural",
    "it-it": "it-IT-IsabellaNeural", "it": "it-IT-IsabellaNeural",
    "pt-br": "pt-BR-FranciscaNeural", "pt": "pt-BR-FranciscaNeural",
    "ru-ru": "ru-RU-SvetlanaNeural", "ru": "ru-RU-SvetlanaNeural",
    "ar-sa": "ar-SA-ZariyahNeural", "ar": "ar-SA-ZariyahNeural",
}

VOICE_SHORT_RE = re.compile(r"^([a-z]{2,3}(?:-[A-Za-z0-9]{2,12})+)-([A-Za-z0-9]+Neural)$")


def clean_tts_text(raw: str) -> str:
    """Strip control characters rejected by Microsoft Speech Service while keeping normal punctuation."""
    chars = list(str(raw or ""))
    for i, ch in enumerate(chars):
        code = ord(ch)
        if (0 <= code <= 8) or (11 <= code <= 12) or (14 <= code <= 31):
            chars[i] = " "
    return "".join(chars).strip()


def split_escaped_utf8_chunks(escaped_text: str, max_bytes: int = 3800) -> list[str]:
    """Split XML-escaped text into UTF-8 byte chunks without breaking multi-byte chars or XML entities."""
    raw = escaped_text.encode("utf-8")
    chunks: list[str] = []
    while len(raw) > max_bytes:
        cut = raw.rfind(b"\n", 0, max_bytes)
        if cut < 0:
            cut = raw.rfind(b" ", 0, max_bytes)
        if cut <= 0:
            cut = max_bytes
            while cut > 0 and (raw[cut] & 0xC0) == 0x80:
                cut -= 1
        amp = raw.rfind(b"&", max(0, cut - 12), cut)
        if amp >= 0 and raw.find(b";", amp, cut) < 0:
            cut = amp
        if cut <= 0:
            cut = max_bytes
        piece = raw[:cut].decode("utf-8", errors="ignore").strip()
        if piece:
            chunks.append(piece)
        raw = raw[cut:].lstrip()
    tail = raw.decode("utf-8", errors="ignore").strip()
    if tail:
        chunks.append(tail)
    return chunks


def short_to_ssml_voice(short_name: str) -> str:
    """Convert an Edge short voice name (including script/regional subtags) into the SSML identifier."""
    if short_name.startswith("Microsoft Server Speech Text to Speech Voice ("):
        return short_name
    match = VOICE_SHORT_RE.fullmatch(short_name.strip())
    if not match:
        return "Microsoft Server Speech Text to Speech Voice (en-GB, HollieNeural)"
    return f"Microsoft Server Speech Text to Speech Voice ({match.group(1)}, {match.group(2)})"


def js_utc_timestamp() -> str:
    """Return a UTC timestamp formatted like JavaScript Date.toString() for Speech config headers."""
    return time.strftime("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)", time.gmtime())
