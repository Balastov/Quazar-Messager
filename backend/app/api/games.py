"""Список известных игр для приложения для компьютера (см. core/games.py)."""
from fastapi import APIRouter, Response

from app.core import games

router = APIRouter(prefix="/games", tags=["games"])


@router.get("/known")
async def known_games(response: Response) -> list[dict]:
    """Какие программы — игры. Без входа: в списке нет ничего личного."""
    response.headers["Cache-Control"] = "public, max-age=86400"
    return games.KNOWN
