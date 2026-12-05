#!/usr/bin/env python3
"""Собирает digest-workflow.json — сценарий n8n «ежедневная сводка новостей в Спутник Квазара».

Код узлов лежит рядом (settings.js, parse.js, compose.js), JSON для импорта собирается из них:
    python3 deploy/n8n/digest/build.py
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
SETTINGS = "$('Настройки и темы').first().json.settings"

NOTE = """## Ежедневная сводка в Спутник Квазара

1. Откройте узел **Настройки и темы**: вставьте адрес вебхука Спутника и Account ID Cloudflare, поправьте темы.
2. В узле **ИИ пишет сводку** создайте учётные данные *Header Auth*: Name `Authorization`, Value `Bearer <токен Cloudflare>`.
3. **Execute workflow** — проверка; сводка придёт в Спутник.
4. Переключатель **Active** — дальше сводка приходит сама каждый день в 9:00 по Москве (время — в первом узле).

Новости ищет Bing News по запросам тем, пересказывает модель gpt-oss-120b в Cloudflare Workers AI."""


def node(name, type_, version, position, parameters, **extra):
    return {"parameters": parameters, "name": name, "type": f"n8n-nodes-base.{type_}", "typeVersion": version,
            "position": position, **extra}


def code(name, file, position):
    return node(name, "code", 2, position, {"jsCode": (HERE / file).read_text()})


def build() -> dict:
    nodes = [
        node("Описание", "stickyNote", 1, [-40, -320], {"content": NOTE, "height": 300, "width": 620}),
        node("Каждый день в 9:00", "scheduleTrigger", 1.2, [0, 0],
             {"rule": {"interval": [{"field": "cronExpression", "expression": "0 9 * * *"}]}}),
        code("Настройки и темы", "settings.js", [220, 0]),
        node("Читаем новости", "httpRequest", 4.2, [440, 0], {
            "url": "={{ $json.url }}",
            "sendHeaders": True,
            "headerParameters": {"parameters": [{"name": "User-Agent", "value": "Mozilla/5.0 (X11; Linux x86_64) QuazarDigest/1.0"}]},
            "options": {"response": {"response": {"responseFormat": "text", "outputPropertyName": "xml"}}, "timeout": 20000},
        }, onError="continueRegularOutput", retryOnFail=True, maxTries=2, waitBetweenTries=3000),
        code("Отбираем новости", "parse.js", [660, 0]),
        node("ИИ пишет сводку", "httpRequest", 4.2, [880, 0], {
            "method": "POST",
            "url": f"=https://api.cloudflare.com/client/v4/accounts/{{{{ {SETTINGS}.cloudflareAccountId }}}}/ai/run/{{{{ {SETTINGS}.model }}}}",
            "authentication": "genericCredentialType",
            "genericAuthType": "httpHeaderAuth",
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": "={{ JSON.stringify($json.request) }}",
            "options": {"timeout": 180000},
        }, onError="continueRegularOutput", retryOnFail=True, maxTries=3, waitBetweenTries=5000),
        code("Собираем сообщения", "compose.js", [1100, 0]),
        node("В Спутник", "httpRequest", 4.2, [1320, 0], {
            "method": "POST",
            "url": f"={{{{ {SETTINGS}.webhookUrl }}}}",
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": "={{ JSON.stringify({ text: $json.text }) }}",
            # По одному сообщению с паузой — части сводки приходят по порядку.
            "options": {"batching": {"batch": {"batchSize": 1, "batchInterval": 1500}}},
        }, retryOnFail=True, maxTries=3, waitBetweenTries=5000),
    ]
    chain = [n["name"] for n in nodes[1:]]
    connections = {a: {"main": [[{"node": b, "type": "main", "index": 0}]]} for a, b in zip(chain, chain[1:])}
    return {
        "name": "Квазар · ежедневная сводка новостей",
        "nodes": nodes,
        "connections": connections,
        "settings": {"executionOrder": "v1", "timezone": "Europe/Moscow"},
        "pinData": {},
        "active": False,
    }


if __name__ == "__main__":
    out = HERE / "digest-workflow.json"
    out.write_text(json.dumps(build(), ensure_ascii=False, indent=2) + "\n")
    print(out)
