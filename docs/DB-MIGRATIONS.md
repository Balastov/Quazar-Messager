# Миграции базы данных (Alembic)

С 3.0.x схема PostgreSQL меняется только миграциями Alembic в `backend/migrations/versions`.
`create_all` и `ALTER TABLE ... IF NOT EXISTS` в `app/main.py` больше нет.

## Как применяются

Backend сам выполняет `alembic upgrade head` при старте (`app/core/migrations.py`, вызов в `lifespan`),
до приёма запросов, под advisory-блокировкой PostgreSQL. Деплой (`docker compose up -d --build`)
ничего дополнительно не делает. Если миграция упала — backend не стартует, ошибка в
`docker compose logs backend`, а изменения ревизии откатываются (все ревизии старта — одна транзакция).

## Как добавить изменение схемы

1. Поменяйте модель в `backend/app/models`.
2. Сгенерируйте ревизию на базе, где применены все прежние миграции (например, локальной dev-базе):
   ```bash
   cd backend
   DATABASE_URL=postgresql+asyncpg://quazar:quazar@localhost:5432/quazar alembic upgrade head
   DATABASE_URL=postgresql+asyncpg://quazar:quazar@localhost:5432/quazar alembic revision --autogenerate -m "что меняем"
   ```
3. Прочитайте сгенерированный файл: переименования колонок, перенос данных, `NOT NULL` для
   существующих строк и значения enum автогенерация не умеет — допишите вручную.
4. Тест `tests/test_migrations.py` проверяет, что миграции дают ровно схему моделей и что голова одна.

Полезное: `alembic current`, `alembic history`, `alembic check` (есть ли расхождения моделей и базы).

## Базовая ревизия 0001

`0001_baseline` — снимок схемы 3.0.0. На пустой базе она создаёт все таблицы. На базе от прежнего
старта (прод) существующие таблицы не трогает, создаёт только недостающие и выполняет прежние
идемпотентные `ALTER ... IF NOT EXISTS` из `main.py` — один последний раз. Поэтому `alembic stamp`
для прода не нужен.

Откат кода на версию до Alembic безопасен: прежний старт идемпотентен, а таблицу `alembic_version`
он не замечает.
