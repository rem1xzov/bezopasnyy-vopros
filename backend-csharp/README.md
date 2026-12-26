# C#-бэкенд «Безопасный вопрос»

Второй сервер проекта на ASP.NET Core (minimal API, `net8.0`). Он отдаёт те же публичные файлы с теми же заголовками безопасности и обслуживает те же `POST /api/agent` и `POST /api/agent/reset` с тем же JSON-контрактом, что и `server.mjs` на Node.js. Фронтенд от выбора бэкенда не меняется.

## Запуск

Нужен .NET 8 SDK. В Windows можно дважды щёлкнуть `backend-csharp\start.bat` — он соберёт проект, запустит сервер в отдельном окне на <http://127.0.0.1:3001> и откроет сайт.

Вручную из корня проекта:

```powershell
dotnet run --project backend-csharp\BezopasnyyVopros.Backend.csproj -c Release
```

Откройте <http://127.0.0.1:3001>.

Если `dotnet` не в PATH, используйте полный путь, например `%LOCALAPPDATA%\Microsoft\dotnet\dotnet.exe`.

Без `DEEPSEEK_API_KEY` сайт полностью работает на проверенных сценариях, а агент честно отвечает `status: "not_configured"`. Чтобы включить живого помощника, задайте ключ перед запуском:

```powershell
$env:DEEPSEEK_API_KEY = "ваш-ключ"
dotnet run --project backend-csharp\BezopasnyyVopros.Backend.csproj -c Release
```

Файл `.env` в корне проекта подхватывается автоматически (как и в Node-версии через `start.bat`): строки `KEY=VALUE`, комментарии `#`. Настоящие переменные окружения имеют приоритет. `.env` добавлен в `.gitignore` и наружу не отдаётся.

## Переменные окружения

| Переменная | По умолчанию | Назначение |
| --- | --- | --- |
| `PORT` | `3001` | Порт C#-бэкенда (у Node-версии по умолчанию `3000`, поэтому они не конфликтуют) |
| `HOST` | `127.0.0.1` | Адрес, на котором слушает сервер |
| `SITE_ROOT` | ищется вверх от текущей папки | Корень сайта с `index.html` и `styles.css` |
| `ASPNETCORE_URLS` | — | Стандартная переменная ASP.NET Core; если задана, заменяет `HOST`/`PORT` |
| `DEEPSEEK_API_KEY` | — | Ключ DeepSeek; без него агент выключен |
| `DEEPSEEK_MODEL` | `deepseek-flash` | Модель DeepSeek |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | Адрес API |
| `DEEPSEEK_WEB_SEARCH` | включён | Значение `off` отключает встроенный `deepseek_web_search` |
| `AGENT_RATE_LIMIT` | `20` | Запросов к API в минуту с одного IP; `0` отключает ограничение |

## Файлы

| Файл | Назначение |
| --- | --- |
| `BezopasnyyVopros.Backend.csproj` | Проект ASP.NET Core `net8.0` без внешних NuGet-пакетов |
| `Program.cs` | Точка входа: порт, белый список статики, заголовки безопасности, маршруты API, обработка 404/405/500 |
| `DotEnv.cs` | Загрузчик `.env` из корня проекта |
| `Agent/AgentApi.cs` | HTTP-обработчики `/api/agent` и `/api/agent/reset`: лимит тела 16 КБ, JSON, 415/413/400/429, сессии в памяти (30 минут, максимум 500) |
| `Agent/AgentService.cs` | Один диалог: политика → модель → очистка ответа, история не длиннее 12 сообщений |
| `Agent/SafetyPolicy.cs` | Порт `agent/policy.js` и правил распознавания из `assistant.js`: остановка мошенничества, отказы, скрытие личных данных, очистка ссылок и телефонов |
| `Agent/SystemPrompt.cs` | Системная инструкция модели (порт `agent/system-prompt.js`) |
| `Agent/DeepSeekClient.cs` | Адаптер DeepSeek: JSON по промпту, `thinking: disabled`, `safety_check: high`, встроенный поиск, таймаут 25 секунд |
| `smoke-test.mjs` | Интеграционная проверка: сборка, запуск, статика, API, лимиты, `.env`, заглушка DeepSeek |
| `start.bat` | Быстрый запуск на Windows |

## Что важно знать

- **Тот же контракт.** `POST /api/agent` с `{"message": "..."}` и необязательным заголовком `X-Agent-Session` возвращает `{status, reply, sessionId, usedSearch}`. `POST /api/agent/reset` с `{"sessionId": "..."}` возвращает `{"ok": true}`. Статусы: `ok`, `urgent`, `refused`, `not_configured`, `error`, `rate_limited`.
- **Те же заголовки.** CSP, `Referrer-Policy`, `Permissions-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Cross-Origin-*`, `Cache-Control: no-store`; заголовок `Server` скрыт; у `robots.txt` нет только CSP.
- **Тот же белый список.** Наружу отдаются только файлы из списка в `Program.cs` (включая `pages.js` и пять страниц-памяток). Исходники, тесты, `agent/`, `backend-csharp/`, `.env` и документация получают 404.
- **Никаких логов запросов.** Провайдеры логирования ASP.NET Core отключены, при старте печатается одна строка с адресом. Тексты сообщений, ключи и ответы модели не выводятся и не пишутся на диск.
- **Сессии только в памяти.** История живёт в `AgentService` внутри процесса, очищается по `/api/agent/reset`, по истечении 30 минут без запросов и при перезапуске. Просроченные сессии и счётчики частоты удаляются лениво, при очередном запросе (в Node-версии для этого есть таймер раз в минуту).
- **Совпадение с Node-версией.** `SafetyPolicy`, `AgentService`, `SystemPrompt` и `DeepSeekClient` повторяют поведение `agent/*.js`; политика сверена с Node на наборе фраз и ответов модели. Если меняете правила в `agent/policy.js`, внесите те же изменения в `Agent/SafetyPolicy.cs` и наоборот.

## Проверка

```powershell
npm run test:backend
```

Скрипт `smoke-test.mjs` сам находит .NET SDK (в PATH, в `%LOCALAPPDATA%\Microsoft\dotnet` или в `DOTNET_EXE`), собирает проект, поднимает сервер на локальных портах и проверяет 17 сценариев: статику и заголовки, HEAD, запрет приватных путей, 405, 415/400/413, `not_configured` без ключа, переиспользование и сброс сессии, остановку мошеннических сценариев, отказы, отсутствие логов, 429 с `Retry-After`, загрузку `.env`, а также полный путь с локальной заглушкой DeepSeek (ключ в заголовке, параметры запроса, скрытие телефонов и почты, очистка ссылок в ответе, ошибка провайдера). Внешняя сеть при этом не используется.

Подробное описание архитектуры — в [HOW-IT-WORKS.md](../HOW-IT-WORKS.md).
