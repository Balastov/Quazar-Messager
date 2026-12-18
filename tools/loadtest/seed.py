"""Тестовые люди для нагрузочного прогона: одна рабочая Звезда на всех и групповые чаты по 50.

ТОЛЬКО ДЛЯ СТЕНДА: пишет тысячи выдуманных людей прямо в базу из DATABASE_URL.
Запуск из backend/ внутри контейнера стенда (см. README.md):
    python /loadtest/seed.py 5000 --test-stand > users.json
"""
import asyncio, json, sys
if "--test-stand" not in sys.argv:
    sys.exit("Только для стенда: добавьте --test-stand (см. tools/loadtest/README.md)")
sys.argv.remove("--test-stand")
from sqlalchemy import insert
from app.core.database import AsyncSessionLocal
from app.core.security import create_access_token
from app.models.user import User
from app.models.chat import Chat, ChatMember
from app.models.star import Star, StarMember
N = int(sys.argv[1]) if len(sys.argv) > 1 else 5000
GROUP = 50
async def main():
    import uuid
    users = [{"id": str(uuid.uuid4()), "username": f"u{i}", "phone": f"+7900{i:07d}", "first_name": f"U{i}"} for i in range(N)]
    async with AsyncSessionLocal() as db:
        await db.execute(insert(User), users)
        star_id = str(uuid.uuid4())
        await db.execute(insert(Star), [{"id": star_id, "name": "Компания", "kind": "work", "owner_id": users[0]["id"], "role_permissions": {}, "banned_words": []}])
        await db.execute(insert(StarMember), [{"star_id": star_id, "user_id": u["id"], "role": "owner" if i == 0 else "member"} for i, u in enumerate(users)])
        chats = []
        members = []
        for g in range(0, N, GROUP):
            cid = str(uuid.uuid4()); chats.append({"id": cid, "type": "group", "name": f"Отдел {g//GROUP}"})
            members += [{"chat_id": cid, "user_id": u["id"]} for u in users[g:g+GROUP]]
        await db.execute(insert(Chat), chats)
        await db.execute(insert(ChatMember), members)
        await db.commit()
    out = [{"id": u["id"], "t": create_access_token(u["id"], method="password"), "chat": chats[i // GROUP]["id"]} for i, u in enumerate(users)]
    print(json.dumps(out))
asyncio.run(main())
