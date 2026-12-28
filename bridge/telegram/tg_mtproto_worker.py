"""
Isolated local Telegram MTProto read-only worker (Telethon).

Stores credentials strictly outside the git repo at:
  C:\\Users\\VAKSINA\\.jarvis\\telegram\\config.json

Commands:
  --status               Print safe JSON status (ZERO secrets / session tokens).
  --inbox [--max 50]     Return ALL unread dialogs with exact sender, count, type,
                         latest message preview (OTP-redacted), and timestamp.
  --read-chat <query>    Read latest messages from one matching chat/contact (read-only).
  --contacts [--max 150] List personal dialog display names & usernames only (read-only, NO messages/phones).
  --login                Interactive first-time login (run by owner in PowerShell).

NEVER prints api_hash, session_string, 2FA password, or OTP codes.
"""

from __future__ import annotations

import asyncio
import getpass
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

# Force UTF-8 stdio on Windows
try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

DEFAULT_CONFIG_PATH = Path.home() / ".jarvis" / "telegram" / "config.json"

OTP_RE = re.compile(
    r"((?:kod|code|код\s+подтверждения|verification\s+code|otp|one[- ]time\s+password|"
    r"tasdiqlash\s+kodi|пароль|login\s+code|telegram\s+code|pin)[^\d\n]{0,28})\b(\d{4,8})\b",
    re.IGNORECASE | re.UNICODE,
)


def redact_otp(text: str) -> str:
    return OTP_RE.sub(r"\1[MAXFIY_KOD]", str(text or ""))


def load_config(path: Path = DEFAULT_CONFIG_PATH) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return None
        api_id = int(data.get("apiId") or 0)
        api_hash = str(data.get("apiHash") or "").strip()
        session = str(data.get("sessionString") or "").strip()
        if api_id <= 0 or len(api_hash) < 16 or len(session) < 20:
            return None
        return {"apiId": api_id, "apiHash": api_hash, "sessionString": session}
    except Exception:
        return None


def save_config(api_id: int, api_hash: str, session_string: str, path: Path = DEFAULT_CONFIG_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"apiId": int(api_id), "apiHash": api_hash.strip(), "sessionString": session_string.strip()}
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def emit(obj: dict[str, Any]) -> None:
    print(json.dumps(obj, ensure_ascii=False))


def entity_display_name(entity: Any) -> str:
    if entity is None:
        return "Noma'lum"
    title = getattr(entity, "title", None)
    if title:
        return str(title).strip()
    parts = [getattr(entity, "first_name", None) or "", getattr(entity, "last_name", None) or ""]
    name = " ".join(p.strip() for p in parts if p and p.strip()).strip()
    if name:
        return name
    username = getattr(entity, "username", None)
    if username:
        return f"@{username}"
    return "Noma'lum"


def classify_dialog(dialog: Any) -> str:
    if getattr(dialog, "is_user", False):
        ent = getattr(dialog, "entity", None)
        if getattr(ent, "bot", False):
            return "bot"
        return "personal"
    if getattr(dialog, "is_group", False):
        return "group"
    if getattr(dialog, "is_channel", False):
        return "channel"
    return "other"


async def cmd_inbox(max_dialogs: int = 80, config_path: Path = DEFAULT_CONFIG_PATH) -> None:
    from telethon import TelegramClient
    from telethon.sessions import StringSession

    cfg = load_config(config_path)
    if not cfg:
        emit({
            "ok": False,
            "verified": False,
            "code": "tg_mtproto_not_configured",
            "error": "Telegram API hali sozlanmagan. PowerShell’da \"node .\\scripts\\setup-telegram-api.mjs\" buyrug‘ini ishga tushiring.",
        })
        return

    client = TelegramClient(StringSession(cfg["sessionString"]), cfg["apiId"], cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            emit({
                "ok": False,
                "verified": False,
                "code": "tg_mtproto_unauthorized",
                "error": "Telegram API sessiyasi eskirgan — \"node .\\scripts\\setup-telegram-api.mjs\" bilan qayta kiring.",
            })
            return

        dialogs = await client.get_dialogs(limit=max(20, min(200, max_dialogs)))
        unread_items = []
        total_unread_messages = 0

        for d in dialogs:
            cnt = int(getattr(d, "unread_count", 0) or 0)
            if cnt <= 0:
                continue
            total_unread_messages += cnt
            msg = getattr(d, "message", None)
            preview = ""
            sent_at = None
            is_outgoing = False
            if msg is not None:
                is_outgoing = bool(getattr(msg, "out", False))
                raw_text = getattr(msg, "message", None) or getattr(msg, "text", None) or ""
                if not raw_text and getattr(msg, "media", None) is not None:
                    raw_text = "[media/fayl]"
                preview = redact_otp(" ".join(str(raw_text).split()))[:160]
                dt = getattr(msg, "date", None)
                if dt is not None:
                    try:
                        sent_at = dt.isoformat()
                    except Exception:
                        sent_at = None
            ent = getattr(d, "entity", None)
            unread_items.append({
                "name": entity_display_name(ent),
                "username": getattr(ent, "username", None),
                "chatType": classify_dialog(d),
                "unreadCount": cnt,
                "preview": preview,
                "sentAt": sent_at,
                "isOutgoing": is_outgoing,
            })

        # Sort: personal chats FIRST, then bots, groups, channels; newest first within type
        order = {"personal": 0, "bot": 1, "group": 2, "channel": 3, "other": 4}
        unread_items.sort(key=lambda x: (order.get(x["chatType"], 9), -(x["unreadCount"] or 0)))

        emit({
            "ok": True,
            "verified": True,
            "source": "telegram_mtproto",
            "totalUnreadChats": len(unread_items),
            "totalUnreadMessages": total_unread_messages,
            "personalCount": sum(1 for x in unread_items if x["chatType"] == "personal"),
            "groupCount": sum(1 for x in unread_items if x["chatType"] == "group"),
            "channelCount": sum(1 for x in unread_items if x["chatType"] == "channel"),
            "botCount": sum(1 for x in unread_items if x["chatType"] == "bot"),
            "dialogs": unread_items[:40],
        })
    finally:
        await client.disconnect()


async def cmd_read_chat(query: str, limit: int = 8, config_path: Path = DEFAULT_CONFIG_PATH) -> None:
    from telethon import TelegramClient
    from telethon.sessions import StringSession

    cfg = load_config(config_path)
    if not cfg:
        emit({"ok": False, "verified": False, "code": "tg_mtproto_not_configured", "error": "Telegram API hali sozlanmagan."})
        return
    q = str(query or "").strip().lower()
    if not q:
        emit({"ok": False, "verified": False, "error": "Kontakt nomi ko‘rsatilmadi."})
        return

    client = TelegramClient(StringSession(cfg["sessionString"]), cfg["apiId"], cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            emit({"ok": False, "verified": False, "code": "tg_mtproto_unauthorized", "error": "Telegram API sessiyasi eskirgan."})
            return
        dialogs = await client.get_dialogs(limit=100)
        hit = None
        for d in dialogs:
            name = entity_display_name(d.entity).lower()
            uname = str(getattr(d.entity, "username", "") or "").lower()
            if q == name or q == uname or q in name or (uname and q in uname):
                hit = d
                break
        if hit is None:
            emit({"ok": False, "verified": False, "code": "chat_not_found", "error": f'"{query}" kontakti topilmadi.'})
            return
        msgs = await client.get_messages(hit.entity, limit=max(1, min(20, limit)))
        out = []
        for m in reversed(msgs):
            raw = getattr(m, "message", None) or ("[media/fayl]" if getattr(m, "media", None) else "")
            dt = getattr(m, "date", None)
            out.append({
                "out": bool(getattr(m, "out", False)),
                "text": redact_otp(" ".join(str(raw).split()))[:300],
                "sentAt": dt.isoformat() if dt else None,
            })
        emit({
            "ok": True,
            "verified": True,
            "source": "telegram_mtproto",
            "chatName": entity_display_name(hit.entity),
            "unreadCount": int(getattr(hit, "unread_count", 0) or 0),
            "messages": out,
        })
    finally:
        await client.disconnect()


async def cmd_contacts(max_dialogs: int = 150, config_path: Path = DEFAULT_CONFIG_PATH) -> None:
    """List personal dialog display names & usernames ONLY (no messages, no phones, no secrets)."""
    from telethon import TelegramClient
    from telethon.sessions import StringSession

    cfg = load_config(config_path)
    if not cfg:
        emit({"ok": False, "verified": False, "code": "tg_mtproto_not_configured", "contacts": []})
        return

    client = TelegramClient(StringSession(cfg["sessionString"]), cfg["apiId"], cfg["apiHash"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            emit({"ok": False, "verified": False, "code": "tg_mtproto_unauthorized", "contacts": []})
            return
        dialogs = await client.get_dialogs(limit=max(20, min(200, max_dialogs)))
        contacts = []
        seen = set()
        for d in dialogs:
            if not getattr(d, "is_user", False):
                continue
            ent = getattr(d, "entity", None)
            if ent is None or getattr(ent, "bot", False) or getattr(ent, "is_self", False) or getattr(ent, "deleted", False):
                continue
            name = entity_display_name(ent)
            username = str(getattr(ent, "username", None) or "").strip() or None
            if not name or name == "Noma'lum":
                continue
            key = (name.lower(), (username or "").lower())
            if key in seen:
                continue
            seen.add(key)
            contacts.append({"name": name, "username": username})
        emit({
            "ok": True,
            "verified": True,
            "source": "telegram_mtproto",
            "count": len(contacts),
            "contacts": contacts[:200],
        })
    finally:
        await client.disconnect()


async def cmd_login(config_path: Path = DEFAULT_CONFIG_PATH) -> None:
    from telethon import TelegramClient
    from telethon.errors import ApiIdInvalidError, PhoneNumberInvalidError, SessionPasswordNeededError
    from telethon.sessions import StringSession

    print("\n=== JARVIS — Rasmiy Telegram API (MTProto) Ulanish ===")
    print("1) https://my.telegram.org → Development Tools bo‘limiga kiring.")
    print("2) Chiqqan 'App api_id' (raqam) va 'App api_hash' (32 ta belgi) ni quyida kiriting.")
    print(f"   (Faqat {config_path} da saqlanadi — chatga yozmang!)\n")

    api_id_raw = re.sub(r"\D+", "", input("App api_id (raqam): ").strip())
    if not api_id_raw:
        print("XATO: api_id bo‘sh yoki noto‘g‘ri.")
        return
    api_id = int(api_id_raw)
    api_hash = re.sub(r"\s+", "", getpass.getpass("App api_hash (32 ta belgi, o‘ng klik yoki Ctrl+V bilan joylang, ekranda ko‘rinmaydi): "))
    print(f"  (kiritildi: {len(api_hash)} ta belgi)")
    if not re.fullmatch(r"[0-9a-fA-F]{32}", api_hash):
        print("XATO: App api_hash aynan 32 ta harf/raqam (0-9, a-f) bo‘lishi kerak! Qaytadan nusxalab urinib ko‘ring.")
        return
    phone = re.sub(r"[\s\-()]+", "", input("Telefon raqam (+998...): ").strip())
    if re.fullmatch(r"\d{9}", phone):
        phone = "+998" + phone
    elif re.fullmatch(r"998\d{9}", phone):
        phone = "+" + phone
    print(f"  (raqam: {phone})")

    client = TelegramClient(StringSession(), api_id, api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            try:
                await client.send_code_request(phone)
            except ApiIdInvalidError:
                print("\nXATO: api_id yoki api_hash mos kelmadi. https://my.telegram.org/apps sahifasidan ikkalasini aniq qayta nusxalab kiriting.")
                return
            except PhoneNumberInvalidError:
                print(f"\nXATO: Telefon raqam noto‘g‘ri: {phone} (+998 bilan 12 ta raqam bo‘lishi kerak).")
                return
            code = re.sub(r"\D+", "", input("Telegram’ga kelgan tasdiqlash kodi: ").strip())
            try:
                await client.sign_in(phone=phone, code=code)
            except SessionPasswordNeededError:
                pw = getpass.getpass("Telegram 2-bosqichli (Cloud) paroli (ekranda ko‘rinmaydi): ")
                await client.sign_in(password=pw)
        me = await client.get_me()
        session_str = client.session.save()
        save_config(api_id, api_hash, session_str, config_path)
        dialogs = await client.get_dialogs(limit=80)
        unread = sum(1 for d in dialogs if int(getattr(d, "unread_count", 0) or 0) > 0)
        print(f"\nOK! Ulandi: {entity_display_name(me)} (o‘qilmagan chatlar: {unread})")
        print(f"Saqlandi: {config_path}")
        print("\nEndi JARVIS Bridge ni qayta ishga tushiring: node .\\bridge\\server.mjs")
    finally:
        await client.disconnect()


def main() -> None:
    args = sys.argv[1:]
    cfg_override = os.environ.get("JARVIS_TG_CONFIG")
    cfg_path = Path(cfg_override) if cfg_override else DEFAULT_CONFIG_PATH

    if "--status" in args:
        cfg = load_config(cfg_path)
        emit({
            "configured": cfg is not None,
            "configPath": str(cfg_path),
        })
        return

    if "--login" in args:
        asyncio.run(cmd_login(cfg_path))
        return

    if "--read-chat" in args:
        idx = args.index("--read-chat")
        q = args[idx + 1] if idx + 1 < len(args) else ""
        asyncio.run(cmd_read_chat(q, config_path=cfg_path))
        return

    if "--contacts" in args:
        max_n = 150
        if "--max" in args:
            i = args.index("--max")
            if i + 1 < len(args):
                try:
                    max_n = int(args[i + 1])
                except ValueError:
                    max_n = 150
        asyncio.run(cmd_contacts(max_dialogs=max_n, config_path=cfg_path))
        return

    if "--inbox" in args or not args:
        max_n = 80
        if "--max" in args:
            i = args.index("--max")
            if i + 1 < len(args):
                try:
                    max_n = int(args[i + 1])
                except ValueError:
                    max_n = 80
        asyncio.run(cmd_inbox(max_dialogs=max_n, config_path=cfg_path))
        return

    emit({"ok": False, "error": f"Unknown args: {args}"})
    sys.exit(2)


if __name__ == "__main__":
    main()
