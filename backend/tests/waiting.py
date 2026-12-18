"""Ожидание фоновых задач в тестах.

Фиксированная пауза («подождать 0,15 с и проверить») на медленной машине CI иногда короче,
чем фоновая задача с записью в базу, — так падали тесты присутствия. Ждём само событие,
но не дольше `timeout`.
"""
import asyncio
from typing import Callable


async def eventually(check: Callable[[], object], timeout: float = 5.0, step: float = 0.02) -> None:
    """Ждёт, пока `check()` станет истинным; иначе падает с AssertionError."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not check():
        if loop.time() >= deadline:
            raise AssertionError(f"Не дождались условия за {timeout} с")
        await asyncio.sleep(step)
