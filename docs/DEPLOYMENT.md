# Развёртывание

## Требования

- Node.js 22.13 или новее.
- Публичный домен с валидным TLS-сертификатом. `localhost` и самоподписанный сертификат кабинет разработчика не примет.
- Постоянный каталог данных. В нём лежит SQLite с зашифрованными токенами.

## Переменные

Скопируйте `.env.example` в `.env` и заполните:

| Переменная | Зачем |
| --- | --- |
| `PUBLIC_URL` | Адрес, который увидят Битрикс24 и MCP-клиенты |
| `BITRIX_CLIENT_ID` / `BITRIX_CLIENT_SECRET` | Ключи из карточки приложения |
| `TOKEN_ENCRYPTION_KEY` | `openssl rand -hex 32`. После первых установок ключ менять нельзя |
| `ONPREM_HOSTS` | Домены коробочных порталов через запятую |
| `YOOKASSA_SHOP_ID` / `YOOKASSA_SECRET_KEY` | Необязательная оплата Pro |
| `BILLING_SECRET` | Ручное подтверждение оплаты через `POST /billing/confirm` |

## Адреса в кабинете разработчика

Подставьте свой домен:

- Ссылка на приложение: `https://mcp.nsl-marketing.ru/app`
- Ссылка на установочное приложение: `https://mcp.nsl-marketing.ru/install`
- Путь для первоначальной установки совпадает с мастером установки
- Обработчик событий, который приложение регистрирует само: `https://mcp.nsl-marketing.ru/hooks/bitrix`
- Redirect URI для OAuth: `https://mcp.nsl-marketing.ru/oauth/bitrix/callback`
- Лицензия: `https://mcp.nsl-marketing.ru/legal/eula`
- Политика: `https://mcp.nsl-marketing.ru/legal/privacy`

Redirect URI должен быть указан в настройках приложения. Битрикс24 сверяет его со своей стороны и не принимает адрес из query-параметра.

## Docker

```bash
docker compose up -d --build
```

Перед прокси отдайте наружу только HTTPS. Прокси должен передавать `Authorization` и не буферизовать ответы MCP.

## Проверка после выкладки

1. `GET /health` возвращает `ok: true`.
2. `GET /legal/eula` и `GET /legal/privacy` открываются без авторизации.
3. `POST /mcp/unknown` без токена отвечает `401` и заголовком `WWW-Authenticate`.
4. Установка на чистый портал доходит до `BX24.installFinish` и открывает страницу приложения.
5. Удаление приложения с включённой очисткой данных убирает портал из базы сервера.
