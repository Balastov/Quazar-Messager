"""Нагрузочный генератор: клиенты как приложение Квазара (ping каждые 25 с, сообщения в группы).

usage: load.py <proc_index> <nprocs> <schedule json> <msg_every_sec> <out> [conn_per_sec]
  schedule — [[онлайн_всего, сколько_держать_с], ...]; nprocs процессов делят людей поровну.
Переменные: QZ_USERS (users.json из seed.py), QZ_URL (ws://127.0.0.1:8002/ws?token=).
Каждая ступень пишет в out строку "step": задержки входа, сообщений и пинга (мс), отказы, обрывы."""
import asyncio, json, os, random, sys, time
import websockets

idx, nprocs = int(sys.argv[1]), int(sys.argv[2])
schedule = json.loads(sys.argv[3])     # [[target_online_total, hold_sec], ...]
MSG_EVERY = float(sys.argv[4])
RATE = float(sys.argv[6]) if len(sys.argv) > 6 else 25
OUT = sys.argv[5]
URL = os.environ.get("QZ_URL", "ws://127.0.0.1:8002/ws?token=")
users = json.load(open(os.environ.get("QZ_USERS", "users.json")))[idx::nprocs]
T0 = time.time()
log = open(OUT, "w")
stats = {"connect_ok": 0, "connect_fail": 0, "drops": 0}
lat_msg, lat_conn, lat_ping = [], [], []

def emit(kind, **kw):
    log.write(json.dumps({"t": round(time.time() - T0, 2), "k": kind, **kw}) + "\n")

async def client(u, stop):
    t = time.time()
    try:
        ws = await websockets.connect(URL + u["t"], open_timeout=30, ping_interval=None, max_queue=None)
    except Exception as e:
        stats["connect_fail"] += 1; emit("connect_fail", e=type(e).__name__, s=getattr(getattr(e, "response", None), "status_code", None)); return
    pending_ping = None
    async def reader():
        nonlocal pending_ping
        async for raw in ws:
            now = time.time()
            ev = json.loads(raw)
            ty = ev.get("type")
            if ty == "presence_snapshot":
                lat_conn.append(now - t)
            elif ty == "pong" and pending_ping:
                lat_ping.append(now - pending_ping); pending_ping = None
            elif ty == "new_message":
                p = ev.get("payload", "")
                if p.startswith("load ") and ev.get("sender_id") != u["id"]:
                    lat_msg.append(now - float(p.split()[1]))
    rt = asyncio.create_task(reader())
    stats["connect_ok"] += 1
    next_ping = time.time() + random.uniform(0, 25)
    next_msg = time.time() + random.uniform(5, MSG_EVERY * 2)
    try:
        while not stop.is_set() and not rt.done():
            now = time.time()
            if now >= next_ping:
                pending_ping = now; await ws.send('{"type":"ping"}'); next_ping = now + 25
            if MSG_EVERY > 0 and now >= next_msg:
                await ws.send(json.dumps({"type": "send_message", "chat_id": u["chat"], "payload": f"load {now}"}))
                next_msg = now + random.expovariate(1 / MSG_EVERY)
            await asyncio.sleep(0.5)
        if rt.done() and not stop.is_set():
            stats["drops"] += 1
    except Exception:
        stats["drops"] += 1
    finally:
        rt.cancel()
        try: await ws.close()
        except Exception: pass

def pct(a, p):
    if not a: return None
    a = sorted(a); return round(a[min(len(a) - 1, int(len(a) * p))] * 1000)

async def main():
    stop = asyncio.Event(); tasks = []; started = 0
    for target, hold in schedule:
        mine = target // nprocs
        while started < min(mine, len(users)):
            tasks.append(asyncio.create_task(client(users[started], stop))); started += 1
            await asyncio.sleep(1 / RATE)
        lat_msg.clear(); lat_ping.clear(); lat_conn_step = list(lat_conn)
        await asyncio.sleep(hold)
        emit("step", online=target, conn_p50=pct(lat_conn, .5), conn_p95=pct(lat_conn, .95),
             msg_n=len(lat_msg), msg_p50=pct(lat_msg, .5), msg_p95=pct(lat_msg, .95), msg_max=pct(lat_msg, 1.0),
             ping_n=len(lat_ping), ping_p50=pct(lat_ping, .5), ping_p95=pct(lat_ping, .95), **stats)
        lat_conn.clear(); log.flush()
    stop.set(); await asyncio.gather(*tasks, return_exceptions=True)
    log.close()

asyncio.run(main())
