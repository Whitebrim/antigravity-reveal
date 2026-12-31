<div align="center">

<img src="assets/logo.svg" alt="Antigravity Reveal Logo" width="84" />

# Antigravity Reveal

Нативные пункты **«Показать в проводнике / Finder / файловом менеджере»**, **«Открыть в приложении по умолчанию»** и **«Копировать путь»** в ПКМ-меню ссылок на файлы/папки в чате Antigravity — плюс подменю **«Открыть →»** со всеми папками чата по ПКМ в списке чатов.

[![Release](https://img.shields.io/github/v/release/Whitebrim/antigravity-reveal?style=flat-square&color=3b82f6&sort=semver)](https://github.com/Whitebrim/antigravity-reveal/releases/latest)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0%20npm%20packages-10b981?style=flat-square)](#установка)
[![Context Overhead](https://img.shields.io/badge/context%20tokens-0-0ea5e9?style=flat-square)](#как-это-работает)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-6366f1?style=flat-square)](#установка)
[![Languages](https://img.shields.io/badge/i18n-12%20languages-8b5cf6?style=flat-square)](#возможности)
[![License: MIT](https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square)](LICENSE)

[English](README.md) · Русский

[Возможности](#возможности) · [Установка](#установка) · [Как это работает](#как-это-работает) · [FAQ](#faq) · [Скачать ZIP](https://github.com/Whitebrim/antigravity-reveal/releases/latest/download/antigravity-reveal.zip)

<br />

<table>
  <tr>
    <td align="center" valign="middle" width="44%">
      <img src="https://github.com/user-attachments/assets/6b565af8-1ffc-43fa-be36-00a8704a7e58" width="310" alt="Контекстное меню ссылки на файл в чате Antigravity" />
      <br />
      <sub><b>ПКМ по файлу в чате</b></sub>
    </td>
    <td align="center" valign="middle" width="56%" rowspan="2">
      <img src="https://github.com/user-attachments/assets/c2ef0d00-e9c7-4e68-80dd-640297ad1443" width="460" alt="Подменю «Открыть» в контекстном меню чата в списке чатов" />
      <br /><br />
      <sub><b>Подменю «Открыть» в списке чатов</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center" valign="middle">
      <img src="https://github.com/user-attachments/assets/4e31d7f8-eb45-4810-8e48-d3defbed1653" width="260" alt="Контекстное меню ссылки на папку в чате Antigravity" />
      <br />
      <sub><b>ПКМ по папке в чате</b></sub>
    </td>
  </tr>
</table>

</div>

---

## Зачем это нужно?

В Google Antigravity ПКМ по кликабельной ссылке на файл или папку в чате показывает только **«Копировать»** — нельзя ни открыть файл в проводнике/Finder, ни запустить его в приложении по умолчанию, ни быстро открыть папки артефактов, scratch или логов конкретного чата из левого сайдбара.

**Antigravity Reveal** добавляет всё это прямо в нативные контекстные меню Antigravity — **без патча `app.asar`**, **без слётов после обновлений** и с **0 токенов контекста**.

---

## Возможности

### 1. ПКМ по файлу или папке в чате
При нажатии ПКМ по любой кликабельной ссылке файла или папки в чате (родное **«Копировать»** и остальные пункты остаются на месте):

- **Для файлов:**
  - **Показать в проводнике** *(Windows)* · **Показать в Finder** *(macOS)* · **Показать в файловом менеджере** *(Linux)* — выделяет файл в системном файловом менеджере (срезает `#L10-L20` и поддерживает WSL-пути).
  - **Открыть в приложении по умолчанию** — открывает файл в системном приложении по умолчанию.
  - **Копировать путь** — копирует чистый системный путь в буфер обмена.
- **Для папок:**
  - **Открыть папку** — открывает саму папку в Проводнике / Finder / файловом менеджере.
  - **Копировать путь** — копирует чистый системный путь папки в буфер обмена.

### 2. ПКМ или кнопка `⋯` у чата в списке чатов → «Открыть»
В секцию **«Копировать» / «Создать ответвление» / «Разделить»** — как в ПКМ-меню, так и в выпадающем меню по кнопке **`⋯`** справа от чата — добавляется подменю **«Открыть →»** (с нативными иконками в меню `⋯`) со всеми реально существующими папками **именно этого чата** (пустые опциональные папки автоматически скрываются):

| Группа | Пункт меню | Расположение | Действие |
| :--- | :--- | :--- | :--- |
| **Проект** | **Папка проекта (`<имя>`)** | Workspace URI чата *(поддержка multi-root)* | Открыть папку |
| **Чат** | **Артефакты чата** | `~/.gemini/<app>/brain/<id>/` | Открыть папку |
| | **Временные файлы (`scratch`)** *(если не пуста)* | `brain/<id>/scratch/` | Открыть папку |
| | **Загруженные файлы** *(если не пуста)* | `brain/<id>/.user_uploaded/` | Открыть папку |
| **Диагностика** | **Логи и транскрипт** *(если не пуста)* | `brain/<id>/.system_generated/logs/` | Открыть папку |
| | **Выводы инструментов** *(если не пуста)* | `brain/<id>/.system_generated/steps/` | Открыть папку |
| | **Фоновые задачи** *(если не пуста)* | `brain/<id>/.system_generated/tasks/` | Открыть папку |
| | **Сабагенты** *(если не пуста)* | `brain/<id>/.system_generated/subagents/` | Открыть папку |
| | **Песочница браузера** *(если не пуста)* | `brain/<id>/browser_sandbox/` | Открыть папку |
| | **Медиа и скриншоты** *(если не пуста)* | `brain/<id>/.tempmediaStorage/` | Открыть папку |
| | **База чата (`.db`)** | `conversations/<id>.db` | Показать файл |

### 3. Автоматическая локализация (12 языков)
Сам подстраивается под активный язык интерфейса Antigravity (включая языковые пакеты `host-i18n` из `antigravity-usage-monitor`):
`en`, `ru`, `uk`, `zh-CN`, `zh-TW`, `ja`, `ko`, `de`, `fr`, `es`, `pt-BR`, `it`.

---

## Установка

**Требования:** Node.js 20+ *(рекомендуется Node 22+ для встроенного `node:sqlite`)*. **Установка npm-пакетов не требуется.**

### Вариант 1: Установка из ZIP в одну команду (без Git)

**Windows (PowerShell):**
```powershell
$p = "$env:USERPROFILE\.gemini\config\plugins"
New-Item -ItemType Directory -Path $p -Force | Out-Null
Invoke-WebRequest "https://github.com/Whitebrim/antigravity-reveal/releases/latest/download/antigravity-reveal.zip" -OutFile "$env:TEMP\antigravity-reveal.zip"
Expand-Archive "$env:TEMP\antigravity-reveal.zip" -DestinationPath $p -Force
```

**macOS / Linux:**
```bash
mkdir -p ~/.gemini/config/plugins
curl -fsSL "https://github.com/Whitebrim/antigravity-reveal/releases/latest/download/antigravity-reveal.zip" -o /tmp/antigravity-reveal.zip
unzip -o /tmp/antigravity-reveal.zip -d ~/.gemini/config/plugins
```

### Вариант 2: Git Clone

**Windows (PowerShell):**
```powershell
git clone https://github.com/Whitebrim/antigravity-reveal.git "$env:USERPROFILE\.gemini\config\plugins\antigravity-reveal"
```

**macOS / Linux:**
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

## Как это работает

- **Без патча `app.asar`:** подключается к окну по локальному CDP (`DevToolsActivePort` на `127.0.0.1`) и держит лёгкий хук в памяти — спокойно переживает любые автообновления Antigravity.
- **0 токенов контекста:** работает как 0-tool MCP stdio keep-alive (`tools/list` возвращает `[]`), стартует автоматически вместе с Antigravity (App и IDE), не создаёт пустых вкладок и мгновенно снимает хуки при выключении плагина.
- **Полная автономность:** не зависит от других плагинов и спокойно сосуществует с `antigravity-usage-monitor`.
- **Локальная безопасность:** внутренний мост слушает строго `127.0.0.1` на случайном порту, проверяет 256-bit токен сессии (`X-Agy-Reveal-Token`) и loopback `Origin`, а системный файловый менеджер запускает строго с `shell: false`.

---

## FAQ

**Конфликтует ли с `antigravity-usage-monitor`?**
Нет. Оба плагина спокойно работают вместе, не дублируют флаг `--remote-debugging-port=0`, используют изолированные пространства имён, а `antigravity-reveal` дополнительно подхватывает локаль из `host-i18n` у `usage-monitor`.

**Включил плагин, но пункты в меню ещё не появились.**
Запустите `npm run doctor` внутри папки плагина — он покажет, запущен ли Antigravity с `--remote-debugging-port=0`. На Windows/Linux/IDE достаточно один раз перезапустить Antigravity после первого включения плагина.

**Диагностика и тесты:**
```bash
npm run doctor            # Проверка CDP-портов и открытых окон Antigravity
npm run configure-launch  # Ручная настройка флага --remote-debugging-port=0
npm test                  # Запуск всех 25 автотестов (0 зависимостей)
```

## Лицензия

[MIT](LICENSE)
