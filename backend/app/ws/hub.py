import asyncio
import json
import logging
import uuid
from collections import defaultdict
from typing import Any, Callable

from fastapi import WebSocket

from app.core import cluster

log = logging.getLogger(__name__)

SEND_TIMEOUT_SEC = 10.0


def conn_id(websocket: Any) -> str:
    """Постоянный id соединения: по нему другие копии backend обращаются к сокету."""
    cid = getattr(websocket, "_quazar_conn_id", None)
    if not cid:
        cid = uuid.uuid4().hex
        try:
            websocket._quazar_conn_id = cid
        except Exception:  # noqa: BLE001
            cid = f"obj{id(websocket)}"
    return cid


def _registry(user_id: str) -> str:
    return cluster.key("conns", user_id)


class ConnectionManager:
    """
    Соединения WebSocket.
    user_connections: user_id -> список WebSocket этой копии backend (мультиустройства).
    Несколько копий (app/core/cluster.py): каждая доставляет своим сокетам, а события для чужих
    уходят по шине; реестр всех соединений — в Redis (qz:conns:<user> → conn_id → сведения).
    """

    def __init__(self):
        self.user_connections: dict[str, list[WebSocket]] = defaultdict(list)
        # Кого ещё позвать, когда вход завершили (app/core/live.py): (человек, сеанс, кроме сеанса).
        self.on_close: list[Callable[[str, str | None, str | None], None]] = []

    # --- подключение -------------------------------------------------------------------------

    async def connect(self, websocket: WebSocket, user_id: str):
        await websocket.accept()
        self.user_connections[user_id].append(websocket)
        await self.register(websocket, user_id)

    async def register(self, websocket: Any, user_id: str, **state: Any) -> None:
        """Записать (обновить) соединение в общем реестре."""
        redis = cluster.client()
        if redis is None:
            return
        info = {
            "inst": cluster.INSTANCE_ID,
            "sid": getattr(websocket, "_quazar_session_id", None),
            "active": getattr(websocket, "_quazar_active", True),
            "game": getattr(websocket, "_quazar_game", None),
            **state,
        }
        try:
            await redis.hset(_registry(user_id), conn_id(websocket), json.dumps(info, default=str))
        except Exception:  # noqa: BLE001
            log.warning("conn registry write failed", exc_info=True)

    def disconnect(self, websocket: WebSocket, user_id: str):
        conns = self.user_connections.get(user_id, [])
        if websocket in conns:
            conns.remove(websocket)
        if not conns:
            self.user_connections.pop(user_id, None)

    async def unregister(self, websocket: Any, user_id: str) -> None:
        redis = cluster.client()
        if redis is None:
            return
        try:
            await redis.hdel(_registry(user_id), conn_id(websocket))
        except Exception:  # noqa: BLE001
            log.warning("conn registry delete failed", exc_info=True)

    # --- кто подключён ----------------------------------------------------------------------

    def _local_info(self, ws: Any) -> dict:
        return {
            "conn": conn_id(ws),
            "inst": cluster.INSTANCE_ID,
            "sid": getattr(ws, "_quazar_session_id", None),
            "active": getattr(ws, "_quazar_active", True),
            "game": getattr(ws, "_quazar_game", None),
        }

    async def connections(self, user_id: str) -> list[dict]:
        """Все соединения человека во всех копиях: {conn, inst, sid, active, game}."""
        redis = cluster.client()
        if redis is None:
            return [self._local_info(ws) for ws in self.user_connections.get(user_id, [])]
        try:
            raw = await redis.hgetall(_registry(user_id))
        except Exception:  # noqa: BLE001 — без Redis знаем хотя бы свои
            log.warning("conn registry read failed", exc_info=True)
            return [self._local_info(ws) for ws in self.user_connections.get(user_id, [])]
        local = {conn_id(ws): ws for ws in self.user_connections.get(user_id, [])}
        out: list[dict] = []
        dead: list[str] = []
        for cid, value in raw.items():
            try:
                info = json.loads(value)
            except ValueError:
                dead.append(cid)
                continue
            inst = info.get("inst")
            if inst == cluster.INSTANCE_ID:
                if cid not in local:
                    dead.append(cid)  # сокет уже закрыт, а запись не успели убрать
                    continue
            elif not await cluster.alive(str(inst)):
                dead.append(cid)  # копия упала вместе с соединением
                continue
            out.append({**info, "conn": cid})
        # Свои сокеты есть всегда, даже если запись в реестр ещё не дошла.
        known = {info["conn"] for info in out}
        out += [self._local_info(ws) for cid, ws in local.items() if cid not in known]
        if dead:
            try:
                await redis.hdel(_registry(user_id), *dead)
            except Exception:  # noqa: BLE001
                pass
        return out

    async def is_connected(self, user_id: str) -> bool:
        if self.user_connections.get(user_id):
            return True
        if not cluster.enabled():
            return False
        return bool(await self.connections(user_id))

    async def has_conn(self, user_id: str, cid: str | None) -> bool:
        if not cid:
            return False
        return any(info["conn"] == cid for info in await self.connections(user_id))

    async def online_count(self) -> int:
        redis = cluster.client()
        if redis is None:
            return len(self.user_connections)
        users: set[str] = set(self.user_connections)
        prefix = _registry("")
        try:
            async for name in redis.scan_iter(match=prefix + "*", count=500):
                uid = name[len(prefix):]
                if uid not in users and await self.connections(uid):
                    users.add(uid)
        except Exception:  # noqa: BLE001
            log.warning("online count failed", exc_info=True)
        return len(users)

    # --- отправка -----------------------------------------------------------------------------

    async def send(self, websocket: WebSocket, event: dict):
        try:
            await websocket.send_text(json.dumps(event))
        except Exception:
            pass

    async def _send_text(self, ws: Any, text: str) -> None:
        try:
            # Медленный клиент (забитый канал) не задерживает остальных дольше этого.
            await asyncio.wait_for(ws.send_text(text), SEND_TIMEOUT_SEC)
        except asyncio.TimeoutError:
            log.info("websocket send timed out, closing the connection")
            try:
                await ws.close(code=1011)
            except Exception:
                pass
        except Exception:
            pass

    async def _send_local_many(self, user_ids: list[str], text: str, exclude_conn: str | None = None) -> None:
        """Всем сокетам этих людей в этой копии — одновременно, а не по очереди."""
        sockets = [
            ws for uid in user_ids for ws in self.user_connections.get(uid, ())
            if not (exclude_conn and conn_id(ws) == exclude_conn)
        ]
        if len(sockets) == 1:
            await self._send_text(sockets[0], text)
        elif sockets:
            await asyncio.gather(*(self._send_text(ws, text) for ws in sockets))

    async def send_to_user(self, user_id: str, event: dict, exclude_conn: str | None = None):
        """Всем устройствам человека (кроме exclude_conn), где бы они ни были подключены."""
        await self._send_local_many([user_id], json.dumps(event), exclude_conn)
        await cluster.publish("send", users=[user_id], event=event, exclude_conn=exclude_conn)

    async def send_to_conn(self, user_id: str, cid: str, event: dict) -> None:
        """Одному соединению (звонок идёт на конкретном устройстве)."""
        for ws in list(self.user_connections.get(user_id, [])):
            if conn_id(ws) == cid:
                await self.send(ws, event)
                return
        await cluster.publish("send_conn", user=user_id, conn=cid, event=event)

    async def send_to_session(self, user_id: str, session_id: str, event: dict) -> bool:
        """Соединениям одного сеанса устройства. True — такое соединение где-то есть."""
        text = json.dumps(event)
        sent = False
        for ws in list(self.user_connections.get(user_id, [])):
            if getattr(ws, "_quazar_session_id", None) == session_id:
                try:
                    await ws.send_text(text)
                    sent = True
                except Exception:
                    pass
        if cluster.enabled() and not sent:
            remote = [i for i in await self.connections(user_id) if i.get("sid") == session_id and i.get("inst") != cluster.INSTANCE_ID]
            if remote:
                await cluster.publish("send_session", user=user_id, session=session_id, event=event)
                sent = True
        return sent

    async def broadcast_to_chat(self, chat_id: str, event: dict, exclude_user: str | None = None):
        """
        Рассылает событие всем онлайн-участникам чата.
        Список участников берётся из БД в момент вызова (через аргумент user_ids).
        """
        # user_ids передаются снаружи через broadcast_to_users
        pass

    async def broadcast_to_users(self, user_ids: list[str], event: dict, exclude_user: str | None = None):
        targets = [uid for uid in dict.fromkeys(user_ids) if uid != exclude_user]
        if not targets:
            return
        await self._send_local_many(targets, json.dumps(event))
        await cluster.publish("send", users=targets, event=event)

    # --- закрытие -----------------------------------------------------------------------------

    async def close_user(
        self, user_id: str, code: int = 4001, *, session_id: str | None = None,
        except_session: str | None = None, conn: str | None = None,
    ) -> None:
        """Закрыть соединения человека во всех копиях (блокировка, выход, смена пароля)."""
        await self._close_local(user_id, code, session_id, except_session, conn)
        await cluster.publish("close", user=user_id, code=code, session=session_id, except_session=except_session, conn=conn)

    async def _close_local(self, user_id, code, session_id, except_session, conn) -> None:
        if conn is None:
            for tell in self.on_close:
                tell(user_id, session_id, except_session)
        for ws in list(self.user_connections.get(user_id, [])):
            current = getattr(ws, "_quazar_session_id", None)
            if session_id is not None and current != session_id:
                continue
            if except_session is not None and current == except_session:
                continue
            if conn is not None and conn_id(ws) != conn:
                continue
            try:
                await ws.close(code=code)
            except Exception:
                pass


manager = ConnectionManager()


@cluster.on("send")
async def _on_send(data: dict) -> None:
    users = data.get("users") or []
    if not any(manager.user_connections.get(uid) for uid in users):
        return
    await manager._send_local_many(users, json.dumps(data.get("event")), data.get("exclude_conn"))


@cluster.on("send_conn")
async def _on_send_conn(data: dict) -> None:
    for ws in list(manager.user_connections.get(data.get("user"), [])):
        if conn_id(ws) == data.get("conn"):
            await manager.send(ws, data.get("event"))


@cluster.on("send_session")
async def _on_send_session(data: dict) -> None:
    text = json.dumps(data.get("event"))
    for ws in list(manager.user_connections.get(data.get("user"), [])):
        if getattr(ws, "_quazar_session_id", None) == data.get("session"):
            try:
                await ws.send_text(text)
            except Exception:
                pass


@cluster.on("close")
async def _on_close(data: dict) -> None:
    await manager._close_local(
        data.get("user"), int(data.get("code") or 4001), data.get("session"), data.get("except_session"), data.get("conn")
    )
