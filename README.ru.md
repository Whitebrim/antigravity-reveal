<div align="center">

<img src="assets/logo.svg" alt="Antigravity Reveal Logo" width="84" />

# Antigravity Reveal

Нативные пункты **«Показать в проводнике / Finder / файловом менеджере»**, **«Открыть в приложении по умолчанию»** и **«Копировать путь»** в ПКМ-меню ссылок на файлы/папки в чате Antigravity — плюс подменю **«Открыть →»** со всеми папками чата по ПКМ в списке чатов.

**0 npm-зависимостей · Без патча `app.asar` · Windows / macOS / Linux · 12 языков · 0 токенов контекста**

[English](README.md) · Русский

<img width="270" height="183" alt="image" src="https://github.com/user-attachments/assets/4820eb43-b25f-4222-b938-49204861dec8" />
<img width="522" height="400" alt="image" src="https://github.com/user-attachments/assets/c2ef0d00-e9c7-4e68-80dd-640297ad1443" />

</div>

---

## Возможности

### 1. ПКМ по файлу или папке в чате
При нажатии ПКМ по любой кликабельной ссылке файла или папки в чате (с полным сохранением штатного **«Копировать»**):

- **Показать в проводнике** *(Windows)* / **Показать в Finder** *(macOS)* / **Показать в файловом менеджере** *(Linux)* — выделяет файл или папку в системном файловом менеджере (корректно срезает `#L10-L20` и поддерживает WSL-пути).
- **Открыть в приложении по умолчанию** *(для файлов)* / **Открыть папку** *(для папок)*.
- **Копировать путь** — копирует чистый системный путь в буфер обмена.

### 2. ПКМ по чату в списке чатов → «Открыть»
В секцию **«Копировать» / «Создать ответвление» / «Разделить»** добавляется подменю **«Открыть →»** со всеми реально существующими папками **именно этого чата** (пустые опциональные папки автоматически скрываются):

- **Папка проекта (`<имя>`)** *(если чат привязан к workspace; поддерживает multi-root)*
- **Артефакты чата** (`~/.gemini/<app>/brain/<id>/`)
- **Временные файлы (`scratch`)** *(если папка не пуста)*
- **Загруженные файлы** (`.user_uploaded/`) *(если папка не пуста)*
- **Логи и транскрипт** (`.system_generated/logs/`) *(если папка не пуста)*
- **Выводы инструментов** (`.system_generated/steps/`) *(если папка не пуста)*
- **Фоновые задачи** (`.system_generated/tasks/`) *(если папка не пуста)*
- **Сабагенты** (`.system_generated/subagents/`) *(если папка не пуста)*
- **Песочница браузера** (`browser_sandbox/`) *(если папка не пуста)*
- **Медиа и скриншоты** (`.tempmediaStorage/`) *(если папка не пуста)*
- **База чата (`.db`)** (`conversations/<id>.db`) *(выделяет файл)*

### 3. Архитектура без костылей
- **Не трогает `app.asar` и бинарники:** подключается в память окна через локальный CDP (`--remote-debugging-port=0`) — спокойно переживает любые автообновления Antigravity.
- **0 токенов контекста:** работает через минимальный 0-tool MCP keep-alive (`tools/list` возвращает `[]`), не плодит пустых вкладок в боковой панели и мгновенно снимает свои хуки при выключении плагина.
- **Полная автономность:** сам прописывает `--remote-debugging-port=0` в ярлыки Windows, `.desktop` на Linux и `~/.antigravity-ide/argv.json` для Antigravity IDE, не конфликтуя с `antigravity-usage-monitor`.
- **12 языков из коробки:** автоматически подстраивается под текущий язык интерфейса Antigravity (`en`, `ru`, `uk`, `zh-CN`, `zh-TW`, `ja`, `ko`, `de`, `fr`, `es`, `pt-BR`, `it`), включая пакеты `host-i18n` из `usage-monitor`.

---

## Установка

**Требования:** Node.js 20+ (рекомендуется Node 22+ для встроенного `node:sqlite`). Установка npm-пакетов не требуется.

### Windows (PowerShell)

```powershell
git clone https://github.com/Whitebrim/antigravity-reveal.git "$env:USERPROFILE\.gemini\config\plugins\antigravity-reveal"
```

### macOS / Linux

```bash
git clone https://github.com/Whitebrim/antigravity-reveal.git ~/.gemini/config/plugins/antigravity-reveal
```

### Первый запуск

1. Откройте **Plugins → Installed** в Antigravity и убедитесь, что **Antigravity Reveal** включён.
2. **Windows / Linux / Antigravity IDE:** при первом старте плагин сам добавит `--remote-debugging-port=0` в пользовательские ярлыки или `~/.antigravity-ide/argv.json`. Если Antigravity был запущен без этого флага, перезапустите приложение один раз.
3. **macOS Desktop:** подписанный бандл `/Applications/Antigravity.app` никогда не модифицируется — запускайте Antigravity командой:
   ```bash
   open -a "Antigravity" --args --remote-debugging-port=0
   ```
   *(или готовым скриптом `./scripts/macos-launch.sh`).*

> Чтобы отключить автонастройку ярлыков/`argv.json`, задайте `AGY_REVEAL_NO_AUTO_LAUNCH_CONFIG=1`.

---

## Диагностика и тесты

```bash
npm run doctor            # проверка CDP-портов и открытых окон Antigravity
npm run configure-launch  # ручная настройка флага запуска
npm test                  # запуск всех автотестов
```

## Лицензия

[MIT](LICENSE)
