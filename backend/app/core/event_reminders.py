"""Когда напоминать о брони комнаты и о сборе с назначенным временем.

Набор — минуты до начала, 0 — в момент начала: [1440, 60, 0]. Он один на событие: ставит его тот, кто
может событие менять, а уведомления приходят всем участникам. None — «как обычно»: у брони за 10 минут
и в момент начала (второе — без push), у сбора — в момент начала. Пустой набор — не напоминать.
"""

from datetime import datetime, timedelta
from typing import Annotated

from pydantic import AfterValidator, Field

AT_START = 0
MAX_BEFORE = 30 * 24 * 60
MAX_COUNT = 10

# Набор из запроса: без повторов, от раннего к позднему.
Remind = Annotated[
    list[Annotated[int, Field(ge=AT_START, le=MAX_BEFORE)]],
    Field(max_length=MAX_COUNT),
    AfterValidator(lambda minutes: sorted(set(minutes), reverse=True)),
]


def next_at(remind: list[int] | None, starts_at: datetime | None, now: datetime) -> datetime | None:
    """Ближайшее напоминание до начала; прошедшие пропускаем. Момент начала сюда не входит:
    его отмечает само начало встречи или сбора."""
    if not remind or starts_at is None:
        return None
    moments = [starts_at - timedelta(minutes=m) for m in remind if m > AT_START]
    return min((at for at in moments if at > now), default=None)


def tells_start(remind: list[int] | None) -> bool:
    return remind is None or AT_START in remind
