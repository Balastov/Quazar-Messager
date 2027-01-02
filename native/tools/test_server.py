"""Настоящий сервер Quazar для проверки нативных клиентов: пустая база, аккаунты с паролем и одна Звезда.

Запуск из корня репозитория (нужны PostgreSQL и Redis, адреса — в DATABASE_URL и REDIS_URL):
    python native/tools/test_server.py [порт]
Только для разработки: пароли известны, данные прежних запусков стираются. База обязана
называться *_native, чтобы случайно не стереть чужую.

QUAZAR_LIVEKIT — путь к livekit-server (native/tools/livekit.sh его скачает): с ним в Комнатах есть голос.
QUAZAR_LIVEKIT_HOST — где его найдёт приложение; для эмулятора 10.0.2.2.
"""
import asyncio
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
os.chdir(ROOT / "backend")

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
LIVEKIT = os.environ.get("QUAZAR_LIVEKIT")
LIVEKIT_HOST = os.environ.get("QUAZAR_LIVEKIT_HOST", "127.0.0.1")
if LIVEKIT:
    os.environ.update(LIVEKIT_URL="http://127.0.0.1:7880", LIVEKIT_PUBLIC_URL=f"ws://{LIVEKIT_HOST}:7880",
                      LIVEKIT_API_KEY="native-test", LIVEKIT_API_SECRET=secrets.token_hex(32))

import uvicorn  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.core.config import settings  # noqa: E402

PEOPLE = [("alice", "+79990000001", "Алиса", "Волкова"), ("bob", "+79990000002", "Борис", "Громов"),
          ("carol", "+79990000003", "Вера", "Седова"), ("dasha", "+79990000004", "Дарья", "Лунина"),
          ("egor", "+79990000005", "Егор", "Зимин"), ("zoya", "+79990000006", "Зоя", "Орлова"),
          ("galya", "+79990000007", "Галина", "Ветрова"), ("fedor", "+79990000008", "Фёдор", "Мельник"),
          ("ira", "+79990000009", "Ирина", "Лапина"), ("kirill", "+79990000010", "Кирилл", "Дубов"),
          ("lena", "+79990000011", "Елена", "Маркова"),
          ("mila", "+79990000012", "Людмила", "Сомова"), ("oleg", "+79990000013", "Олег", "Рябов"),
          ("rita", "+79990000014", "Маргарита", "Белова"), ("pavel", "+79990000015", "Павел", "Ершов"),
          ("tanya", "+79990000016", "Татьяна", "Озерова"),
          # Удаляет свой аккаунт в LiveServerTest.
          ("yana", "+79990000017", "Яна", "Метелина"),
          # Учитель, к которому ходят в проверке iPhone и iPad; за Нину отвечает сама проверка.
          ("nina", "+79990000018", "Нина", "Аистова")]
PASSWORD = "quazar-test-1"


class SitePrefix:
    """Как nginx на сайте: /api/… → приложение без /api, /ws — как есть."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith("/test/rooms/"):
            # Кто-то вошёл в Комнату или вышел: LiveKit сообщил бы об этом сам. /test/rooms/<joined|left>/<комната>/<кто>
            await rooms(*scope["path"].split("/")[3:])
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return
        if scope["type"] == "http" and scope["path"].startswith("/api/"):
            path = scope["path"][4:]
            scope = {**scope, "path": path, "raw_path": path.encode()}
        await self.app(scope, receive, send)


async def rooms(what, channel_id, user_id):
    from sqlalchemy import select

    from app.core import voice
    from app.core.database import AsyncSessionLocal
    from app.models.user import User

    # Приложение для iPhone своих номеров людей не знает: пускаем и по никнейму.
    async with AsyncSessionLocal() as db:
        user_id = await db.scalar(select(User.id).where(User.username == user_id)) or user_id
    await voice.handle_webhook({"event": f"participant_{what}", "room": {"name": voice.room_name(channel_id)}, "participant": {"identity": user_id}})


async def wipe():
    from app.core.database import engine

    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
    await engine.dispose()


async def seed():
    from app.core.database import AsyncSessionLocal
    from app.core.security import hash_password
    from app.models.user import User, UserIdentity

    async with AsyncSessionLocal() as db:
        people = {}
        for username, phone, first, last in PEOPLE:
            people[username] = User(username=username, phone=phone, first_name=first, last_name=last, phone_discoverable=True,
                        password_hash=hash_password(PASSWORD))
            db.add(people[username])
        # Входят звонком: номер подтверждён заранее. По паролю, как остальных, сервер их уже не пустит.
        for name in ("mila", "rita", "oleg", "pavel", "tanya"):
            people[name].phone_verified_at = datetime.now(timezone.utc)
        await db.flush()
        db.add(UserIdentity(user_id=people["alice"].id, provider="yandex", subject="ya-alice"))
        # Рабочие Звёзды создают только с Quazar Premium.
        people["zoya"].premium_kind = "gift"
        # А «Путеводные» — с подпиской «Бизнес».
        people["lena"].business_kind = "gift"
        await star(db, people)
        await crew(db, people)
        await school(db, people)
        await studio(db, people)
        await db.commit()


async def star(db, people):
    """Рабочая Звезда с двумя этажами; Владеет ею Галина, остальные — не все."""
    from app.core import floors
    from app.core import stars as rules
    from app.models.star import Star, StarChannel, StarMember, StarMessage
    from app.models.star_task import StarTask

    office = Star(name="Квазар Офис", kind="work", owner_id=people["galya"].id, role_permissions=rules.stored_role_permissions(None))
    db.add(office)
    await db.flush()
    for name, role in (("galya", "owner"), ("alice", "member"), ("bob", "moderator"), ("fedor", "member")):
        db.add(StarMember(star_id=office.id, user_id=people[name].id, role=role))
    talk = StarChannel(star_id=office.id, kind="satellite", name="общий", position=0)
    db.add_all([talk, StarChannel(star_id=office.id, kind="satellite", name="объявления", position=1, announcement=True)])
    for i, (name, kind, access) in enumerate((("Переговорная", "meeting", "open"), ("Кухня", "kitchen", "open"), ("Дирекция", "meeting", "invite"))):
        db.add(StarChannel(star_id=office.id, kind="planet", name=name, position=i, room_kind=kind, access=access, capacity=rules.default_capacity(kind)))
    await db.flush()
    await floors.ensure_floors(db, office)
    second = await floors.create_floor(db, office.id, "2 этаж")
    studio = StarChannel(star_id=office.id, kind="planet", name="Студия", position=3, room_kind="coworking", capacity=rules.default_capacity("coworking"))
    db.add(studio)
    await db.flush()
    await floors.place_room(db, studio, second)
    db.add(StarMessage(star_id=office.id, channel_id=talk.id, sender_id=people["galya"].id, text="Созвон сегодня в **15:00**", kind="text"))
    db.add(StarTask(id=str(uuid4()), star_id=office.id, title="Подготовить презентацию", created_by=people["galya"].id, assignee_id=people["fedor"].id, status="open", estimate_hours=20))


CREW_STAR = "00000000-0000-4000-8000-0000000057a2"
CREW_ROOM = "00000000-0000-4000-8000-00000000c0de"


async def crew(db, people):
    """Звезда для тех, кто входит звонком (iPhone и iPad): опрос, ветка, объявления и два этажа."""
    from app.core import floors
    from app.core import stars as rules
    from app.models.star import Star, StarBooking, StarChannel, StarInvite, StarLfg, StarLfgMember, StarMember, StarMessage, StarPoll, StarPollVote

    ship = Star(id=CREW_STAR, name="Экипаж «Вояджера»", kind="work", owner_id=people["mila"].id, role_permissions=rules.stored_role_permissions(None))
    db.add(ship)
    await db.flush()
    for name, role in (("mila", "owner"), ("oleg", "admin"), ("rita", "member"), ("pavel", "member")):
        db.add(StarMember(star_id=ship.id, user_id=people[name].id, role=role))
    bridge = StarChannel(star_id=ship.id, kind="satellite", name="мостик", position=0)
    news = StarChannel(star_id=ship.id, kind="satellite", name="бортовой журнал", position=1, announcement=True)
    galley = StarChannel(star_id=ship.id, kind="satellite", name="камбуз", position=2)
    db.add_all([bridge, news, galley])
    db.add_all([
        StarChannel(id=CREW_ROOM, star_id=ship.id, kind="planet", name="Рубка", position=0, room_kind="meeting", capacity=8),
        StarChannel(star_id=ship.id, kind="planet", name="Каюта капитана", position=1, room_kind="meeting", access="invite", capacity=4),
    ])
    await db.flush()
    await floors.ensure_floors(db, ship)
    await floors.create_floor(db, ship.id, "Нижняя палуба")
    start = datetime.now(timezone.utc) - timedelta(hours=3)

    def say(who, text, minute, channel=bridge, **more):
        message = StarMessage(star_id=ship.id, channel_id=channel.id, sender_id=people[who].id, text=text, created_at=start + timedelta(minutes=minute), **more)
        db.add(message)
        return message

    say("mila", "Всем доброе утро! Сегодня проходим **пояс астероидов**, пристегнитесь.", 0)
    root = say("oleg", "Кто выключил искусственную гравитацию? Мой кофе улетел.", 4)
    await db.flush()
    say("mila", "Это плановая проверка, через пять минут вернём.", 6, thread_id=root.id)
    say("oleg", "Кофе это не вернёт.", 7, thread_id=root.id)
    poll = StarPoll(star_id=ship.id, question="Куда летим после обеда?", options=["Туманность Ориона", "Пояс Койпера", "Домой"], created_by=people["mila"].id)
    db.add(poll)
    await db.flush()
    db.add_all([StarPollVote(poll_id=poll.id, user_id=people["mila"].id, option=0), StarPollVote(poll_id=poll.id, user_id=people["oleg"].id, option=2)])
    say("mila", "", 20, kind="poll", ref_id=poll.id)
    say("mila", "Стыковка со станцией завтра в 10:00.", 30, channel=news)

    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    morning = (now + timedelta(hours=3)).replace(hour=0, minute=0) - timedelta(hours=3)

    def book(who, title, starts, minutes, *guests):
        db.add(StarBooking(star_id=ship.id, channel_id=CREW_ROOM, title=title, starts_at=starts, ends_at=starts + timedelta(minutes=minutes), created_by=people[who].id, attendees=[people[g].id for g in guests]))

    book("mila", "Сверка курса", now - timedelta(minutes=20), 45, "rita", "pavel")
    for day, hour, minutes, who, title in ((1, 10, 60, "oleg", "Планёрка смены"), (1, 13, 90, "mila", "Учебная тревога"), (2, 11, 30, "oleg", "Осмотр двигателя"), (-1, 15, 60, "mila", "Разбор полёта")):
        book(who, title, morning + timedelta(days=day, hours=hour), minutes, *(["rita", "pavel"] if who == "mila" else []))

    party = StarLfg(star_id=ship.id, channel_id=galley.id, title="Настолки в невесомости", slots=4, starts_at=morning + timedelta(days=1, hours=19), created_by=people["mila"].id)
    db.add(party)
    await db.flush()
    db.add(StarLfgMember(lfg_id=party.id, user_id=people["mila"].id))
    say("mila", "", 40, channel=galley, kind="lfg", ref_id=party.id)

    # Сюда вступают по ссылке.
    dock = Star(name="Космопорт «Байкал»", kind="gaming", owner_id=people["mila"].id, role_permissions=rules.stored_role_permissions(None))
    db.add(dock)
    await db.flush()
    db.add_all([
        StarMember(star_id=dock.id, user_id=people["mila"].id, role="owner"),
        StarChannel(star_id=dock.id, kind="satellite", name="зал ожидания", position=0),
        StarInvite(code="baikal-dock", star_id=dock.id, created_by=people["mila"].id),
    ])


async def school(db, people):
    """«Путеводная» Татьяны: у Сони встреча по графику, и она ждёт; пришла и незнакомая Ирина; у Марка урок завтра."""
    from app.core import guide
    from app.core import stars as rules
    from app.models.guide import StarPerson, StarPersonDevice, StarQueueEntry, StarRoomAccess
    from app.models.star import Star, StarBooking, StarChannel, StarMember, StarMessage

    teacher, now = people["tanya"].id, datetime.now(timezone.utc).replace(second=0, microsecond=0)
    star = Star(name="Английский с Татьяной", kind="guide", owner_id=teacher, visit_code=guide.new_code(), role_permissions=rules.stored_role_permissions(None))
    db.add(star)
    await db.flush()
    db.add(StarMember(star_id=star.id, user_id=teacher, role="owner"))
    rooms = {}
    for i, name in enumerate(("Соня", "Марк")):
        rooms[name] = StarChannel(star_id=star.id, kind="planet", name=name, position=i, capacity=rules.DEFAULT_PLANET_CAPACITY)
        person = StarPerson(star_id=star.id, name=name)
        db.add_all([rooms[name], person])
        await db.flush()
        db.add(StarRoomAccess(star_id=star.id, channel_id=rooms[name].id, person_id=person.id))
        if name == "Соня":
            sonya = person
    db.add(StarMessage(star_id=star.id, channel_id=rooms["Соня"].id, sender_id=teacher, text="К уроку: **неправильные глаголы**, страница 12", kind="text"))
    for name, starts in (("Соня", now - timedelta(minutes=5)), ("Марк", now + timedelta(days=1))):
        db.add(StarBooking(star_id=star.id, channel_id=rooms[name].id, title="Урок", starts_at=starts, ends_at=starts + timedelta(hours=3), created_by=teacher, attendees=[]))
    for i, (name, person, room) in enumerate((("Соня", sonya, rooms["Соня"]), ("Ирина", None, None))):
        device = StarPersonDevice(star_id=star.id, person_id=person.id if person else None, key_hash=guide.key_hash(name), guest_name=name, label="Safari · iPhone")
        db.add(device)
        await db.flush()
        # Страниц ожидания на самом деле нет: пусть считается, что они открыты весь прогон.
        db.add(StarQueueEntry(star_id=star.id, channel_id=room.id if room else None, device_id=device.id, created_at=now + timedelta(seconds=i), seen_at=now + timedelta(days=1)))


async def studio(db, people):
    """Пустая «Путеводная» Нины с известной заранее ссылкой."""
    from app.core import stars as rules
    from app.models.star import Star, StarMember

    star = Star(name="Рисование с Ниной", kind="guide", owner_id=people["nina"].id, visit_code="risuem-s-ninoy", role_permissions=rules.stored_role_permissions(None))
    db.add(star)
    await db.flush()
    db.add(StarMember(star_id=star.id, user_id=people["nina"].id, role="owner"))


def fake_gazer():
    """Звездочёт без модели: отвечает всегда одно и то же, но источник и данные — как настоящие."""
    from sqlalchemy import select

    from app.core import stargazer
    from app.models.star import StarChannel, StarMessage

    async def answer(db, star, member, question, tz_name, history, rewrite):
        found = (await db.execute(select(StarMessage, StarChannel).join(StarChannel, StarChannel.id == StarMessage.channel_id).where(
            StarMessage.star_id == star.id, StarMessage.text.contains("гравитацию"), StarMessage.thread_id.is_(None)))).first()
        # Настоящая модель думает несколько секунд.
        await asyncio.sleep(2)
        today = datetime.now(timezone.utc)
        return {
            "answer": "Утром **Олег** заметил, что выключили гравитацию [1]. Это была плановая проверка." + (" Кофе спасти не удалось." if rewrite else ""),
            "sources": [{"number": 1, "kind": "message", "title": found[1].name, "channel_id": found[1].id, "message_id": found[0].id, "thread_id": None, "date": found[0].created_at.isoformat()}],
            # Карточку о посещениях видят только админы, а спрашивают в проверке участники.
            "cards": [{"type": "task_time", "since": str(today.date()), "until": str(today.date()), "minutes": 210, "count": 2, "more": False, "items": [
                {"title": "Вернуть гравитацию", "minutes": 150, "status": "in_progress", "estimate_hours": 4}, {"title": "Найти кофе", "minutes": 60, "status": "done", "estimate_hours": None}],
                "people": [{"name": "Олег Рябов", "minutes": 120}, {"name": "Людмила Сомова", "minutes": 90}]}],
        }

    settings.STARGAZER_STAR_ID, settings.STARGAZER_PROVIDER = CREW_STAR, "openai"
    stargazer._answer = answer


def fake_calls():
    """Проверка номера без звонка: робот сразу отвечает, что с этого номера позвонили."""
    from app.core import zvonok

    async def create(phone):
        return zvonok.Confirmation(call_id=str(secrets.randbelow(10**15)), call_phone="+78001234567", created_at=datetime.now(timezone.utc))

    async def result(call_id, phone):
        return "verified"

    zvonok.configured = lambda: True
    zvonok.create, zvonok.result = create, result


def fake_yandex():
    """Яндекс без Яндекса: страница входа сразу возвращает Алису, а с code=ya-new — новичка. Остальной путь — настоящий."""
    from app.core import yandex
    from app.core.oauth_common import Profile

    async def profile(code, verifier):
        if code == "ya-new":
            return Profile(id=code, login="lev.new", email="lev@example.com", first_name="Лев", last_name="Новиков", phone="+79990000021", avatar_id=None,
                           phone_confirmed=True)
        return Profile(id=code, login="alice", email=None, first_name="Алиса", last_name="Волкова", phone=None, avatar_id=None)

    yandex.enabled = lambda: True
    yandex.authorize_url = lambda state, verifier: f"/api/auth/yandex/callback?state={state}&code=ya-alice"
    yandex.profile_from_code = profile


def fake_apple():
    """Apple: уведомление уходит не ей, а прямо в запущенный симулятор. Остальной путь настоящий: подпись, вид, расширение."""
    import httpx
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from app.core import apns

    key = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    path = Path(tempfile.mkdtemp()) / "apns-key.json"
    path.write_text(json.dumps({"key": key, "key_id": "TESTKEY000", "team_id": "TESTTEAM00"}))
    settings.APNS_KEY_FILE = str(path)

    async def deliver(request):
        try:
            push = await asyncio.create_subprocess_exec("xcrun", "simctl", "push", "booted", request.headers["apns-topic"], "-",
                                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        except FileNotFoundError:
            return httpx.Response(200)  # Не Mac: слать некуда.
        said, _ = await push.communicate(request.content)
        print("simctl push:", said.decode().strip(), flush=True)
        return httpx.Response(200 if push.returncode == 0 else 400, json={"reason": "simctl"})

    apns._client = lambda: httpx.AsyncClient(transport=httpx.MockTransport(deliver))


def own_ip():
    """Адрес этого компьютера в сети. connect у UDP ничего не шлёт, только выбирает, откуда слать."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.connect(("192.0.2.1", 9))
        return probe.getsockname()[0]


def voice_server():
    """Голос Комнат: настоящий LiveKit с настройками сайта (deploy/livekit), но на этом компьютере."""
    own = own_ip()
    config = {
        "port": 7880, "logging": {"level": "info"}, "rtc": {
            # Адрес ровно один, как у сайта: его видят и эмулятор, и Chrome на этом же компьютере.
            # С несколькими (10.0.2.2, мосты Docker) приложение и LiveKit иногда выбирали разные:
            # одно слало на первый, другой отвечал со второго, и связь через полминуты рвалась.
            "udp_port": 7882, "tcp_port": 7881, "node_ip": own, "ips": {"includes": [f"{own}/32"]},
            "use_external_ip": False,
        },
        "keys": {settings.LIVEKIT_API_KEY: settings.LIVEKIT_API_SECRET},
        "room": {"auto_create": False, "empty_timeout": 120, "departure_timeout": 20, "max_participants": 25},
        "webhook": {"api_key": settings.LIVEKIT_API_KEY, "urls": [f"http://127.0.0.1:{PORT}/livekit/webhook"]},
    }
    log = open(Path(tempfile.gettempdir()) / "quazar-livekit.log", "w")
    # JSON — это и YAML тоже.
    return subprocess.Popen([LIVEKIT, "--config-body", json.dumps(config)], stdout=log, stderr=log)


async def main():
    if not settings.DATABASE_URL.rsplit("/", 1)[-1].endswith("_native"):
        sys.exit("DATABASE_URL должен указывать на базу с именем *_native")
    await wipe()
    from app.main import app

    fake_yandex()
    fake_gazer()
    fake_calls()
    fake_apple()
    # uvicorn, остановившись, повторяет сигнал: без этого он убил бы нас раньше, чем мы остановим LiveKit.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    livekit = voice_server() if LIVEKIT else None
    try:
        await serve(app, livekit)
    finally:
        if livekit:
            livekit.terminate()


async def serve(app, livekit):
    # На сайте соединения держит nginx, больше минуты, а uvicorn сам закрывает их через 5 секунд тишины. Запрос, ушедший в этот миг,
    # iOS не повторяет, и приложение пишет «Нет связи с сервером».
    server = uvicorn.Server(uvicorn.Config(SitePrefix(app), host="127.0.0.1", port=PORT,
                                           log_level="warning", timeout_keep_alive=75))
    task = asyncio.create_task(server.serve())
    while not server.started:
        if task.done():
            await task
            return
        await asyncio.sleep(0.1)
    await seed()
    if livekit and livekit.poll() is not None:
        sys.exit("LiveKit не запустился: заняты порты 7880–7882? Журнал — quazar-livekit.log во временной папке")
    print("ready", flush=True)
    await task


asyncio.run(main())
