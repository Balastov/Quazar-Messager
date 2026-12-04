"""Проверка модели черновиков итогов на сервере — только чтение, ничего не сохраняет.

Короткая выдуманная встреча уходит в Cloudflare Workers AI тем же ключом, что у расшифровки;
на экран — формат ответа и разобранный черновик. Ключ не печатается. Запуск (из /opt/quazar):

  git show origin/dev:deploy/scripts/probe-recap-model.py > /tmp/probe-recap-model.py
  docker compose -f docker-compose.prod.yml --env-file .env.prod exec -T backend python - < /tmp/probe-recap-model.py
"""
import json
import os
import re
import time

import httpx

MODEL = os.environ.get("CLOUDFLARE_RECAP_MODEL") or "@cf/openai/gpt-oss-120b"
account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
token = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
if not re.fullmatch(r"[a-fA-F0-9]{32}", account) or not token:
    raise SystemExit("Нет CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN в окружении backend")

system = ("Ты помогаешь подвести итоги рабочей встречи по её расшифровке. Пиши по-русски. Ответ — строго один "
          'JSON-объект: {"title": str, "decisions": "пункты с новой строки, каждый с «• »", '
          '"actions": [{"title": str, "assignee_id": "id из списка или null", "due_on": "ГГГГ-ММ-ДД или null"}]}')
user = """Дата встречи: 2026-12-04, пятница.
Участники Звезды (id — как их называют):
u-1 — Алиса Петрова / @alice
u-2 — Борис Смирнов / @bob

Расшифровка по участникам: перед репликой — имя говорящего.

Расшифровка:
Алиса Петрова [00:00:05]: Коллеги, по релизу. Предлагаю выпускать во вторник, не в пятницу.
Борис Смирнов [00:00:12]: Согласен. Я до понедельника проверю сборку на Андроиде.
Алиса Петрова [00:00:20]: Хорошо. Заметки к релизу напишу я. И давайте больше не релизить в пятницу.
"""
started = time.monotonic()
response = httpx.post(
    f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{MODEL}",
    headers={"Authorization": f"Bearer {token}"}, timeout=180,
    json={"messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
          "max_tokens": 6000, "temperature": 0.2},
)
print(f"Модель {MODEL}: HTTP {response.status_code} за {time.monotonic() - started:.1f} с")
payload = response.json()
result = payload.get("result") if isinstance(payload, dict) else None
print("Ключи ответа:", sorted(payload) if isinstance(payload, dict) else type(payload).__name__,
      "| result:", sorted(result) if isinstance(result, dict) else type(result).__name__)
if not response.is_success:
    print("Ошибки:", payload.get("errors") if isinstance(payload, dict) else payload)
    raise SystemExit(1)
text = None
if isinstance(result, dict):
    if isinstance(result.get("response"), (str, dict)):
        text = result["response"] if isinstance(result["response"], str) else json.dumps(result["response"], ensure_ascii=False)
    elif result.get("choices"):
        text = result["choices"][0]["message"]["content"]
    elif result.get("output"):
        text = "".join(p.get("text", "") for item in result["output"] if item.get("type") == "message"
                       for p in item.get("content", []) if p.get("type") == "output_text")
    print("Расход:", result.get("usage"))
print("Ответ модели:\n", text)
