"""Зарегистрированные Word-результаты сохранённых ответов Open WebUI."""

import json
import re
from collections.abc import Iterator
from urllib.parse import quote

import anyio
import httpx
from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from app.core import telescope
from app.core.star_files import clean_name

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
FILE_ID = r"[a-zA-Z0-9_-]{1,128}"
CONTENT_PATH = re.compile(rf"/api/v1/files/(?P<file_id>{FILE_ID})/content(?:\?attachment=true)?")
WORD_LINK = re.compile(rf"\[(?P<name>[^\[\]\n]+\.docx)\]\({CONTENT_PATH.pattern}\)", re.IGNORECASE)


def result_descriptors(message: dict) -> Iterator[dict]:
    for file in message.get("files") or []:
        if isinstance(file, dict) and file.get("type") == "file":
            yield file
    for item in message.get("output") or []:
        if (not isinstance(item, dict) or item.get("type") != "function_call_output"
                or item.get("status") != "completed"):
            continue
        for file in item.get("files") or []:
            if isinstance(file, dict) and file.get("type") == "file":
                yield file
        for part in item.get("output") or []:
            if not isinstance(part, dict) or part.get("type") != "input_text":
                continue
            text = part.get("text")
            if not isinstance(text, str) or not text.lstrip().startswith("{"):
                continue
            try:
                result = json.loads(text)
            except ValueError:
                continue
            if (isinstance(result, dict) and result.get("type") == "file"
                    and result.get("source") == "open_webui" and result.get("exists") is True):
                yield result


def word_results(message: dict) -> list[dict[str, str]]:
    if message.get("role") != "assistant":
        return []
    found: dict[str, str] = {}
    for file in result_descriptors(message):
        path = file.get("path") or file.get("url")
        name = file.get("name")
        if not isinstance(name, str) or not name.lower().endswith(".docx"):
            continue
        if not path or path == file.get("id"):
            file_id = file.get("id")
        else:
            match = CONTENT_PATH.fullmatch(path) if isinstance(path, str) else None
            file_id = match["file_id"] if match else None
        if isinstance(file_id, str) and re.fullmatch(FILE_ID, file_id):
            found.setdefault(file_id, clean_name(name))
    content = message.get("content")
    if isinstance(content, str):
        for match in WORD_LINK.finditer(content):
            found.setdefault(match["file_id"], clean_name(match["name"]))
    return [{"id": file_id, "name": name} for file_id, name in found.items()]


async def download(file_id: str, session: telescope.Session) -> StreamingResponse:
    try:
        metadata = await telescope.call(f"/api/v1/files/{file_id}", token=session.token)
    except HTTPException as exc:
        if exc.status_code in (403, 404):
            raise HTTPException(404, "Документ недоступен.") from None
        raise
    if not isinstance(metadata, dict) or metadata.get("id") != file_id or metadata.get("user_id") != session.user_id:
        raise HTTPException(404, "Документ недоступен.")
    details = metadata.get("meta")
    original_name = (details.get("name") if isinstance(details, dict) else None) or metadata.get("filename")
    if not isinstance(original_name, str) or not original_name.lower().endswith(".docx"):
        raise HTTPException(404, "Документ недоступен.")
    name = clean_name(original_name)

    client = telescope.http_client(45)
    response = None

    async def close_stream():
        with anyio.CancelScope(shield=True):
            try:
                if response is not None:
                    await response.aclose()
            finally:
                await client.aclose()

    try:
        request = client.build_request(
            "GET", f"/api/v1/files/{file_id}/content", params={"attachment": "true"},
            headers={"Authorization": f"Bearer {session.token}", "Accept-Encoding": "identity"},
        )
        response = await client.send(request, stream=True)
        if response.status_code in (401, 403, 404):
            raise HTTPException(404, "Документ недоступен.")
        content_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if response.status_code != 200 or content_type not in (DOCX, "application/octet-stream", "application/zip"):
            raise HTTPException(502, "Open WebUI не вернул содержимое документа.")
    except BaseException as exc:
        await close_stream()
        if isinstance(exc, httpx.RequestError):
            raise HTTPException(502, "Не удалось получить документ из Open WebUI.") from None
        raise

    async def chunks():
        try:
            async for chunk in response.aiter_bytes(64 * 1024):
                yield chunk
        finally:
            await close_stream()

    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Accel-Buffering": "no",
    }
    length = response.headers.get("content-length", "")
    if length.isascii() and length.isdecimal() and not response.headers.get("content-encoding"):
        headers["Content-Length"] = length
    return StreamingResponse(chunks(), media_type=DOCX, headers=headers, background=BackgroundTask(close_stream))
