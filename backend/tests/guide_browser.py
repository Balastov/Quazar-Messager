"""Учитель, которому открыта «Путеводная», — для проверки «Кабинета» и страницы ученика в настоящем браузере."""
import json
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI
from sqlalchemy import select

from app.core.database import AsyncSessionLocal
from app.core.security import create_access_token
from app.main import app as backend
from app.models.user import User
from app.schemas.user import MeOut
from app.ws.router import router as ws_router
from tests.device_pairing_browser import Spa, tours_done


@asynccontextmanager
async def lifespan(app):
    async with backend.router.lifespan_context(backend):
        async with AsyncSessionLocal() as db:
            # Перезапустили сервер посреди проверки — тот же учитель и те же Комнаты.
            user = (await db.execute(select(User).where(User.username == "guide_teacher"))).scalar_one_or_none()
            if not user:
                user = User(username="guide_teacher", phone="+79990000401", password_hash=None, first_name="Анна",
                            last_name="Учитель", phone_discoverable=True, phone_verified_at=datetime.now(timezone.utc),
                            tutorials=tours_done(), business_kind="gift")
                db.add(user)
                await db.commit()
            data = {"token": create_access_token(user.id), "user": MeOut.model_validate(user).model_dump(mode="json")}
        path = Path(os.environ["PAIR_TEST_BOOTSTRAP"])
        path.write_text(json.dumps(data))
        path.chmod(0o600)
        yield


app = FastAPI(lifespan=lifespan)
app.mount("/api", backend)
app.include_router(ws_router)
app.mount("/", Spa(directory=str(Path(__file__).resolve().parents[2] / "web/dist"), html=True))
