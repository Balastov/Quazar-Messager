"""Загрузка документов в OWUI и привязка файлов черновика к владельцу и чату."""

import re
from pathlib import PurePath
from time import time
from typing import Literal
from urllib.parse import unquote

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field, ValidationError

from app.core import secret_box, telescope
from app.core.star_files import clean_name

MAX_BYTES = 10 * 1024 * 1024
MAX_ATTACHMENTS = 5
FILE_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
}


class FileScope(BaseModel):
    star_id: str
    user_id: str
    owui_user_id: str
    chat_id: str


class Receipt(BaseModel):
    kind: Literal["telescope-attachment"]
    scope: FileScope
    file_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    name: str = Field(min_length=1, max_length=255)
    expires_at: float

    def reference(self) -> dict[str, str]:
        return {"type": "file", "id": self.file_id, "url": self.file_id, "name": self.name}


async def upload(request: Request, encoded_name: str, scope: FileScope, token: str) -> dict[str, str]:
    name = clean_name(unquote(encoded_name))
    mime = FILE_TYPES.get(PurePath(name).suffix.lower())
    if not mime:
        raise HTTPException(415, "Поддерживаются PDF, DOCX, XLSX, TXT, MD и CSV.")
    declared = request.headers.get("content-length", "")
    if declared.isdecimal() and int(declared) > MAX_BYTES:
        raise HTTPException(413, "Один файл может занимать до 10 МБ.")
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "Один файл может занимать до 10 МБ.")
        content.extend(chunk)
    if not content:
        raise HTTPException(422, "Файл пуст.")
    data = await telescope.call("/api/v1/files/", method="POST", token=token,
                                params={"process": True, "process_in_background": True},
                                files={"file": (name, bytes(content), mime)})
    file_id = data.get("id") if isinstance(data, dict) else None
    if not isinstance(file_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", file_id):
        raise HTTPException(502, "Open WebUI не вернул идентификатор файла.")
    receipt = Receipt(kind="telescope-attachment", scope=scope, file_id=file_id, name=name,
                      expires_at=time() + 4 * 3600)
    return {"receipt": secret_box.seal(receipt.model_dump_json()), "name": name}


def read_receipt(encoded: str, scope: FileScope) -> Receipt:
    try:
        # Требуем явный discriminator, чтобы другие зашифрованные настройки
        # Quazar никогда не принимались как разрешение на вложение.
        receipt = Receipt.model_validate_json(secret_box.open_sealed(encoded) or "")
    except ValidationError:
        raise HTTPException(404, "Файл недоступен в этой переписке.") from None
    if receipt.scope != scope:
        raise HTTPException(404, "Файл недоступен в этой переписке.")
    if receipt.expires_at <= time():
        raise HTTPException(409, "Срок действия вложения истёк. Добавьте файл ещё раз.")
    return receipt


async def status(receipt: Receipt, token: str) -> Literal["processing", "ready", "failed"]:
    data = await telescope.call(f"/api/v1/files/{receipt.file_id}/process/status", token=token)
    upstream = data.get("status") if isinstance(data, dict) else None
    if upstream == "completed":
        return "ready"
    if upstream in ("pending", "processing"):
        return "processing"
    if upstream == "failed":
        return "failed"
    raise HTTPException(502, "Open WebUI не подтвердил состояние файла.")
