#!/usr/bin/env python3
"""Build sdk/i18n.js from the English strings used by the mini programs.

Run from the repository root of miniprogram-plugins:

    python3 tools/gen_i18n.py

The generated file is what each mini program copies next to utils/oih.js.
A string written at the call site always wins over this table.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parents[1]
LANGS = [
    "ar", "bg", "bn", "ca", "cs", "da", "de", "el", "es", "fi", "fil", "fr",
    "he", "hi", "hr", "hu", "id", "it", "ja", "ko", "ms", "nb", "nl", "pl",
    "pt", "ro", "ru", "sk", "sv", "th", "tr", "uk", "vi", "zh-Hant",
]

# English tokens that stay English in every language. Simplified Chinese at
# the call site is unchanged because the call site's own zh wins.
ALLOW_ENGLISH = {
    "Alt", "CPU", "Ctrl", "HTTP", "HTTPS", "SSH", "Shift", "TCP", "UDP",
    "Unraid", "VNC", "CasaOS", "ZimaOS", "Aria2",
}

KEY_WORD = {
    "ar": "مفتاح", "bg": "Клавиш", "bn": "কী", "ca": "Tecla", "cs": "Klávesa",
    "da": "Tast", "de": "Taste", "el": "Πλήκτρο", "es": "Tecla", "fi": "Näppäin",
    "fil": "Key", "fr": "Touche", "he": "מקש", "hi": "कुंजी", "hr": "Tipka",
    "hu": "Billentyű", "id": "Tombol", "it": "Tasto", "ja": "キー", "ko": "키",
    "ms": "Kekunci", "nb": "Tast", "nl": "Toets", "pl": "Klawisz", "pt": "Tecla",
    "ro": "Tastă", "ru": "Клавиша", "sk": "Kláves", "sv": "Tangent", "th": "ปุ่ม",
    "tr": "Tuş", "uk": "Клавіша", "vi": "Phím", "zh-Hant": "按鍵", "zh": "按键",
}
NUMPAD_WORD = {
    "ar": "لوحة أرقام", "bg": "Цифров блок", "bn": "নামপ্যাড", "ca": "Teclat numèric",
    "cs": "Numerická klávesnice", "da": "Nummertastatur", "de": "Ziffernblock",
    "el": "Αριθμητικό", "es": "Teclado numérico", "fi": "Numeronäppäimistö",
    "fil": "Numpad", "fr": "Pavé numérique", "he": "מקלדת מספרית", "hi": "नंबर पैड",
    "hr": "Numerička tipkovnica", "hu": "Számbillentyűzet", "id": "Papan angka",
    "it": "Tastierino", "ja": "テンキー", "ko": "숫자 키패드", "ms": "Pad nombor",
    "nb": "Numerisk tastatur", "nl": "Numeriek toetsenbord", "pl": "Klawiatura numeryczna",
    "pt": "Teclado numérico", "ro": "Tastatură numerică", "ru": "Цифровой блок",
    "sk": "Numerická klávesnica", "sv": "Numeriskt tangentbord", "th": "แป้นตัวเลข",
    "tr": "Sayısal tuş takımı", "uk": "Цифровий блок", "vi": "Bàn phím số",
    "zh-Hant": "數字鍵", "zh": "数字键",
}
GAMEPAD_WORD = {
    "ar": "يد التحكم", "bg": "Геймпад", "bn": "গেমপ্যাড", "ca": "Comandament",
    "cs": "Gamepad", "da": "Gamepad", "de": "Gamepad", "el": "Χειριστήριο",
    "es": "Mando", "fi": "Ohjain", "fil": "Gamepad", "fr": "Manette", "he": "בקר",
    "hi": "गेमपैड", "hr": "Gamepad", "hu": "Gamepad", "id": "Gamepad", "it": "Gamepad",
    "ja": "ゲームパッド", "ko": "게임패드", "ms": "Gamepad", "nb": "Spillkontroll",
    "nl": "Gamepad", "pl": "Gamepad", "pt": "Controle", "ro": "Gamepad", "ru": "Геймпад",
    "sk": "Gamepad", "sv": "Handkontroll", "th": "เกมแพด", "tr": "Oyun kolu",
    "uk": "Геймпад", "vi": "Tay cầm", "zh-Hant": "手把", "zh": "手柄",
}


def pack(zh: str, **langs: str) -> dict[str, str]:
    missing = [code for code in LANGS if code not in langs]
    if missing:
        raise SystemExit(f"missing {missing} for a string whose zh is {zh!r}")
    out = {"zh": zh}
    out.update(langs)
    return out


def prefixed(table: dict[str, str], rest: str, zh: str) -> dict[str, str]:
    out = {"zh": zh}
    for code in LANGS:
        out[code] = f"{table[code]} {rest}"
    return out


# Hand-written UI strings. zh is the simplified Chinese already shown today.
# Every other app language is explicit so a missing one cannot silently stay English.
HAND: dict[str, dict[str, str]] = {}


def add(en: str, zh: str, **langs: str) -> None:
    HAND[en] = pack(zh, **langs)


def main() -> None:
    from i18n_strings import STRINGS  # noqa: E402

    catalog = dict(STRINGS)
    used = english_strings()
    missing = []
    for en in sorted(used):
        if en in catalog or en in ALLOW_ENGLISH:
            continue
        generated = automatic(en)
        if generated is None:
            missing.append(en)
            continue
        catalog[en] = generated
    if missing:
        raise SystemExit("no translation for:\n" + "\n".join(missing))
    missing_placeholders(catalog)
    text = render(catalog)
    out = ROOT / "sdk" / "i18n.js"
    out.write_text(text, encoding="utf-8")
    print(f"wrote {out} ({len(catalog)} strings)")


def js_unescape(text: str) -> str:
    out: list[str] = []
    i = 0
    while i < len(text):
        if text[i] == "\\" and i + 1 < len(text):
            nxt = text[i + 1]
            out.append({"n": "\n", "t": "\t", "r": "\r", "'": "'", '"': '"', "\\": "\\"}.get(nxt, nxt))
            i += 2
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def english_strings() -> set[str]:
    found: set[str] = set()
    roots = [ROOT / "plugins", ROOT / "sdk" / "device.js", ROOT / "examples"]
    files: list[Path] = []
    for root in roots:
        if root.is_file():
            files.append(root)
        else:
            files.extend(path for path in root.rglob("*.js") if path.name != "oih.js")
    pattern = re.compile(r"""en:\s*(['"])((?:\\.|(?!\1).)*)\1""")
    for path in files:
        for match in pattern.finditer(path.read_text(encoding="utf-8")):
            value = js_unescape(match.group(2))
            if value:
                found.add(value)
    return found


def automatic(en: str) -> dict[str, str] | None:
    for prefix, table, zh_prefix in (
        ("Key ", KEY_WORD, "按键"),
        ("Numpad ", NUMPAD_WORD, "数字键"),
        ("Gamepad ", GAMEPAD_WORD, "手柄"),
    ):
        if en.startswith(prefix) and len(en) > len(prefix):
            return prefixed(table, en[len(prefix):], f"{zh_prefix}{en[len(prefix):]}")
    return None


def missing_placeholders(catalog: dict[str, dict[str, str]]) -> None:
    tokens = re.compile(r"\{[a-zA-Z0-9_]+\}")
    for en, entry in catalog.items():
        want = tokens.findall(en)
        for code, value in entry.items():
            if tokens.findall(value) != want:
                raise SystemExit(f"placeholders of {en!r} / {code} are {value!r}")


def render(catalog: dict[str, dict[str, str]]) -> str:
    lines = [
        "// Generated by tools/gen_i18n.py. Do not edit by hand.",
        "// Extra languages for oih.localize, keyed by the English text.",
        "// A string passed at the call site overrides this table.",
        "'use strict';",
        "",
        "module.exports = {",
    ]
    for en in sorted(catalog):
        lines.append(f"  {json.dumps(en, ensure_ascii=False)}: {{")
        entry = catalog[en]
        keys = ["zh", *LANGS]
        for key in keys:
            lines.append(f"    {json.dumps(key, ensure_ascii=False)}: {json.dumps(entry[key], ensure_ascii=False)},")
        lines.append("  },")
    lines.append("};")
    lines.append("")
    return "\n".join(lines)


if __name__ == "__main__":
    main()
