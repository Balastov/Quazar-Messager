"""Ссылки в «Совместном просмотре»: какой это плеер и как называется ролик.

Само видео через Quazar не идёт: каждый участник открывает его в плеере сайта, сервер хранит только
ссылку и общую позицию. Играет страница web/watch.html, список сайтов у неё тот же (web/src/watch).
"""
from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from urllib.parse import parse_qs, quote, unquote, urlsplit

import httpx

from app.core import link_preview

log = logging.getLogger(__name__)

MAX_ANSWER = 512 * 1024
TIMEOUT = httpx.Timeout(3.0, connect=2.0)
FILE_TYPES = {"mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm", "ogv": "video/ogg"}
LABELS = {"youtube": "YouTube", "rutube": "Rutube", "vk": "VK Видео", "vimeo": "Vimeo", "file": "Видео по ссылке"}
SUPPORTED = "Подойдут ссылки на ролик YouTube, Rutube, VK Видео, Vimeo или прямая ссылка https на файл MP4 или WebM"

_YOUTUBE = {"youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"}
_VK = {"vk.com", "m.vk.com", "vk.ru", "m.vk.ru", "vkvideo.ru", "m.vkvideo.ru"}


class BadLink(ValueError):
    """Такую ссылку вместе не посмотреть; текст — для человека."""


@dataclass(frozen=True)
class VideoLink:
    provider: str
    # Что показать в плеере: id ролика (и через двоеточие ключ доступа, если он есть) или адрес файла.
    ref: str
    url: str


def parse(text: str) -> VideoLink:
    text = text.strip()
    if "://" not in text:
        text = "https://" + text
    try:
        parts = urlsplit(text)
        host = (parts.hostname or "").removeprefix("www.")
        port = parts.port
    except ValueError:
        raise BadLink("Это не похоже на ссылку. " + SUPPORTED) from None
    if parts.scheme not in ("http", "https") or "." not in host or parts.username or parts.password or re.search(r"\s", text):
        raise BadLink("Это не похоже на ссылку. " + SUPPORTED)
    path, query = parts.path, parse_qs(parts.query)

    def arg(name: str) -> str:
        return query.get(name, [""])[0]

    if host == "youtu.be" or host in _YOUTUBE:
        found = re.match(r"/([\w-]{11})(?:/|$)", path) if host == "youtu.be" else re.match(r"/(?:shorts|live|embed|v)/([\w-]{11})(?:/|$)", path)
        video = found.group(1) if found else arg("v") if path.rstrip("/") == "/watch" else ""
        if re.fullmatch(r"[\w-]{11}", video, re.ASCII):
            return VideoLink("youtube", video, f"https://www.youtube.com/watch?v={video}")
        raise BadLink("Откройте на YouTube сам ролик и скопируйте его адрес: ссылки на каналы и плейлисты не подходят")
    if host in ("rutube.ru", "m.rutube.ru"):
        found = re.match(r"/(?:video(?:/private)?|shorts|play/embed)/([0-9a-f]{32})(?:/|$)", path)
        if found:
            key = arg("p") if re.fullmatch(r"[\w-]{1,64}", arg("p"), re.ASCII) else ""
            video = found.group(1)
            url = f"https://rutube.ru/video/private/{video}/?p={key}" if key else f"https://rutube.ru/video/{video}/"
            return VideoLink("rutube", f"{video}:{key}" if key else video, url)
        raise BadLink("Откройте на Rutube сам ролик и скопируйте его адрес: ссылки на каналы и подборки не подходят")
    if host in _VK:
        key = ""
        if path == "/video_ext.php":
            video = f"{arg('oid')}_{arg('id')}"
            key = arg("hash")
        else:
            found = re.search(r"(?:^|/)(?:video|clip)(-?\d+_\d+)(?:/|$|%2F)", f"{path}/{unquote(arg('z'))}")
            video = found.group(1) if found else ""
        if re.fullmatch(r"-?\d{1,20}_\d{1,20}", video, re.ASCII):
            if not re.fullmatch(r"[0-9a-f]{1,64}", key):
                key = ""
            return VideoLink("vk", f"{video}:{key}" if key else video, f"https://vkvideo.ru/video{video}")
        raise BadLink("Откройте в VK Видео сам ролик и скопируйте его адрес: он похож на vkvideo.ru/video-123_456")
    if host in ("vimeo.com", "player.vimeo.com"):
        found = re.match(r"/(?:video/|channels/[\w-]+/|groups/[\w-]+/videos/)?(\d{1,20})(?:/([0-9a-f]{6,40}))?/?$", path)
        if found:
            video, key = found.group(1), found.group(2) or arg("h")
            key = key if re.fullmatch(r"[0-9a-f]{6,40}", key) else ""
            return VideoLink("vimeo", f"{video}:{key}" if key else video, f"https://vimeo.com/{video}" + (f"/{key}" if key else ""))
        raise BadLink("Откройте на Vimeo сам ролик и скопируйте его адрес")
    if path.rsplit(".", 1)[-1].lower() in FILE_TYPES and "." in path:
        if parts.scheme != "https":
            raise BadLink("Нужна ссылка https: файлы по http браузер внутри Quazar не откроет")
        url = parts._replace(fragment="").geturl()
        return VideoLink("file", url, url)
    raise BadLink("С этого сайта вместе посмотреть не получится. " + SUPPORTED)


def label(link_provider: str, url: str) -> str:
    """Название, пока настоящее неизвестно."""
    if link_provider == "file":
        return unquote(urlsplit(url).path.rsplit("/", 1)[-1])[:300] or LABELS["file"]
    return LABELS.get(link_provider, "Видео")


def _question(link: VideoLink) -> str | None:
    """Открытый адрес сайта, который отвечает названием ролика. Только эти сайты: чужие адреса сервер не открывает."""
    if link.provider == "youtube":
        return f"https://www.youtube.com/oembed?format=json&url={quote(link.url, safe='')}"
    if link.provider == "vimeo":
        return f"https://vimeo.com/api/oembed.json?url={quote(link.url, safe='')}"
    if link.provider == "rutube":
        video, _, key = link.ref.partition(":")
        return f"https://rutube.ru/api/video/{video}/?format=json" + (f"&p={key}" if key else "")
    return None


async def _vk_title(link: VideoLink, transport: httpx.AsyncBaseTransport | None) -> str:
    """Открытого ответа с названием у VK нет, а его плеер название не сообщает: берём со страницы ролика."""
    try:
        page = await asyncio.wait_for(link_preview.fetch_preview(link.url, transport), 3)
    except (link_preview.Blocked, TimeoutError):
        return ""
    title = re.split(r"\s+[|—–-]\s+(?:VK Видео|ВКонтакте|смотреть онлайн)", (page or {}).get("title") or "", maxsplit=1, flags=re.I)[0].strip()
    # Вместо ролика — вход или главная страница.
    return "" if re.match(r"(?:VK Видео|VK Video|ВКонтакте|VK|VK ID|Вход|Ошибка|Error)\b", title, re.I) and len(title) < 24 else title


async def describe(link: VideoLink, transport: httpx.AsyncBaseTransport | None = None) -> tuple[str, float | None]:
    """Название и длительность. Сайт не ответил — ("", None): их потом сообщит плеер. transport — для тестов."""
    if link.provider == "vk":
        return await _vk_title(link, transport), None
    question = _question(link)
    if not question:
        return "", None
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False, transport=transport) as client:
            answer = await client.get(question, headers={"Accept": "application/json"})
        if answer.status_code != 200 or len(answer.content) > MAX_ANSWER:
            return "", None
        data = answer.json()
        title, duration = data.get("title"), data.get("duration")
    except (httpx.HTTPError, ValueError, AttributeError) as exc:
        log.info("video link %s: no description: %s", link.provider, type(exc).__name__)
        return "", None
    known = isinstance(duration, (int, float)) and not isinstance(duration, bool) and 0 < duration <= 86400
    return " ".join(title.split())[:300] if isinstance(title, str) else "", float(duration) if known else None
