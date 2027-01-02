"""Своя линия уведомлений для телефонов без сервисов Google (app/core/live.py)."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field

from app.core import live
from app.core.deps import bearer, get_current_user

router = APIRouter(tags=["push"])
Address = Annotated[str, Field(pattern=r"^live:[0-9a-f]{32,64}$")]


class LineIn(BaseModel):
    address: Address


class ReceivedIn(BaseModel):
    address: Address
    ids: list[int] = Field(min_length=1, max_length=200)


# Под /ws, а не под /api: там nginx не обрывает долгие соединения.
@router.post("/ws/push")
async def line(body: LineIn, request: Request, credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)]):
    """Строки JSON по одной на уведомление; пустая строка — «я здесь». Ответ не кончается, пока жив вход."""
    async def check() -> tuple[str, str]:
        # Своё короткое соединение с базой: линия живёт часами и держать его не должна.
        async with live.AsyncSessionLocal() as db:
            user = await get_current_user(credentials, db, request)
            device_id = await live.find(db, user.id, body.address)
        if device_id is None:
            raise HTTPException(status_code=404, detail="Телефон не зарегистрирован")
        return device_id, user.id

    device_id, user_id = await check()
    mine = live.Line(user_id, request.state.device_session_id)
    live.connect(device_id, mine)

    async def still_allowed() -> bool:
        try:
            return (await check())[0] == device_id
        except HTTPException:
            return False

    # X-Accel-Buffering: nginx отдаёт строки сразу, а не копит.
    return StreamingResponse(live.stream(device_id, mine, still_allowed), media_type="application/x-ndjson",
                             headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})


@router.post("/push/live/received")
async def received(body: ReceivedIn):
    """Уведомления дошли. Без входа: адрес знает только само приложение на этом телефоне."""
    await live.received(body.address, body.ids)
    return {"ok": True}
