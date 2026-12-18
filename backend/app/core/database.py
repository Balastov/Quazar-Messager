from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

# Пул соединений одной копии backend. Копий три (backend, backend-2, worker — docs/SCALING.md):
# 3 × (DB_POOL_SIZE + DB_MAX_OVERFLOW) = 60 при max_connections PostgreSQL 100 по умолчанию.
engine = create_async_engine(
    settings.DATABASE_URL,
    echo=False,
    pool_size=settings.DB_POOL_SIZE,
    max_overflow=settings.DB_MAX_OVERFLOW,
    # Всплеск (все переподключаются после выкладки) пережидаем в очереди, а не роняем запросы.
    pool_timeout=settings.DB_POOL_TIMEOUT_SEC,
    # База перезапустилась — мёртвые соединения из пула не достаются запросам.
    pool_pre_ping=True,
    pool_recycle=1800,
)
AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_db() -> AsyncSession:
    async with AsyncSessionLocal() as session:
        yield session
