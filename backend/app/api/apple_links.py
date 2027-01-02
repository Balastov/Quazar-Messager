"""Какие ссылки quazar-msg.ru открывает приложение для iPhone и iPad (Universal Links) и чьи ключи доступа ему верны.

Файл забирает Apple, а не телефон. В нём номер команды разработчика — тот же, что у уведомлений (app/core/apns.py);
нет ключа — нет и файла, ссылки открывает браузер.
"""

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from app.core import apns

router = APIRouter()

BUNDLE = "ru.quazarmsg.app"
# Приложение само открывает только приглашение в Звезду и ссылку учителя (Desk.follow). Остальное — сайт.
PATHS = ("/invite/*", "/visit/*")


@router.get("/.well-known/apple-app-site-association", include_in_schema=False)
def association():
    key = apns.key()
    if key is None:
        raise HTTPException(status_code=404)
    app = f"{key.team_id}.{BUNDLE}"
    return JSONResponse({
        "applinks": {"details": [{"appIDs": [app], "components": [{"/": path} for path in PATHS]}]},
        "webcredentials": {"apps": [app]},
    }, headers={"Cache-Control": "public, max-age=3600"})
