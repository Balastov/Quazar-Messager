# Тестовый стенд

Отдельная копия Quazar со своей базой. Каждый пуш в `dev` после зелёных тестов выкладывается на неё сам
(задание `stand` в `.github/workflows/tests.yml`). Прод по-прежнему обновляется только из `main`.

## Завести

1. Чистый сервер: Ubuntu 24.04, 2 ядра, 4 ГБ памяти, 40 ГБ диска, публичный IPv4.
2. A-запись: `dev.quazar-msg.ru` → адрес сервера.
3. На сервере:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/Balastov/Quazar-Messager/dev/deploy/scripts/setup-stand.sh
   sudo bash setup-stand.sh dev.quazar-msg.ru
   ```

4. В GitHub (Settings → Secrets and variables → Actions) — переменная `STAND_DOMAIN` и секрет
   `STAND_SSH_KEY`: скрипт в конце пишет, что куда вставить.

Снаружи нужны порты 22, 80, 443, 3478 (tcp и udp), 7881/tcp, 7882/udp, 49152–49252/udp.

## Как устроен

- Каталог `/opt/quazar-stand`, те же контейнеры, что на проде, плюс свой nginx (профиль `edge`).
- Секреты свои, в `.env.prod` стенда. Ключей Звонка, Битрикс24, Яндекса, Firebase и Cloudflare нет:
  стенд не звонит и не пишет живым людям. Нужна проверка такой функции — добавьте отдельный тестовый ключ.
- Регистрация без звонка закрыта, поэтому аккаунты создаёт `python -m app.seed_stand`: вход по номеру
  и паролю. На боевом адресе эта команда не работает. Окно «Подтвердите телефон» закрывайте
  кнопкой «Напомнить позже».
- Ключ GitHub на стенде умеет одно: поставить коммит, который уже есть в `dev`.
- Базу прода сюда не копируйте: в ней личные данные, а отложенные напоминания ушли бы второй раз.

## Обслуживание (на сервере стенда)

- Обновить вручную: `sudo -iu quazar-stand quazar-stand-deploy`.
- Начать с пустой базы:
  `cd /opt/quazar-stand && sudo docker compose -f docker-compose.prod.yml --env-file .env.prod --profile edge --profile turn --profile voice down`,
  затем `sudo docker volume rm quazar-stand_postgres_data quazar-stand_redis_data quazar-stand_media_data`
  и снова `setup-stand.sh`.

## Чего стенд не проверяет

Приложения для компьютера и Android по умолчанию ходят на `quazar-msg.ru`. Quazar Next собирается под другой
сервер переменной `QUAZAR_SERVER`, остальным нужна отдельная тестовая сборка. Часть ссылок на сайте
(приглашения, справка) тоже всегда ведёт на боевой адрес.
