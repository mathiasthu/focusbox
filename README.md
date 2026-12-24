<div align="center">

<img src="public/apple-touch-icon.png" width="88" alt="Focusbox icon" />

# focusbox

**A timer. A list. A notepad. That's the whole app.**

[![Latest release](https://img.shields.io/github/v/release/mathiasthu/focusbox?style=flat-square&labelColor=171410&color=E8920D)](https://github.com/mathiasthu/focusbox/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/mathiasthu/focusbox/total?style=flat-square&labelColor=171410&color=E8920D)](https://github.com/mathiasthu/focusbox/releases)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows-171410?style=flat-square)](https://github.com/mathiasthu/focusbox/releases/latest)
[![License: Community](https://img.shields.io/badge/license-Community-171410?style=flat-square)](#license)
[![Discord](https://img.shields.io/badge/Discord-Join-171410?style=flat-square&logo=discord&logoColor=5865F2)](https://discord.gg/ddG9HXYdyC)

[**Website**](https://focusbox.net) · [**Try it in your browser**](https://app.focusbox.net) · [**Download**](https://github.com/mathiasthu/focusbox/releases/latest) · [**Discord**](https://discord.gg/ddG9HXYdyC) · [**Support ♥**](https://buy.stripe.com/00w7sNcd1aCY6lEazB6g80O)

<img src=".github/media/app-window.png" width="720" alt="The Focusbox window: a depleting focus timer and task list on the left, a clean notes page on the right." />

### See it in 54 seconds

<a href="https://focusbox.net/#film"><img src="media/film-poster.jpg" width="720" alt="Play the 54-second Focusbox film: timer, task list, notes, the macOS focus guard and sync." /></a>

[**▶ Watch the film**](https://focusbox.net/#film) · [Download the MP4](media/focusbox-film.mp4)

</div>

Focusbox is a deliberately small focus app. A countdown to work against, a task
list you check off, and a notes page that's always open beside them. It runs on
your own computer, saves everything locally, and never tracks or scores you.
I built it after [Rize started doing too much](https://focusbox.net/focusbox-vs-rize).

## It does three things

- **A timer that winds down** — set 30m / 1h / 1.5h / 2h (or add +5 to +30 when
  it's up). The ring empties as time runs out, then pulses quietly. No sound,
  no log, no score.
- **A list you check off** — type a task, press enter, tick it when it's done.
  The header counts what's left.
- **Notes beside it** — one clean document with headings, bold/italic/strike,
  lists, and checklists. Toolbar or Markdown shortcuts (`# `, `- `, `1. `, `[ ] `).

Plus the quiet extras: light & dark themes, a handful of accent colors, a
macOS menubar countdown, instant
local autosave.

## Download

**[Grab the latest release →](https://github.com/mathiasthu/focusbox/releases/latest)**

| Platform | File | First launch |
|---|---|---|
| **macOS** (Apple Silicon) | `Focusbox_*_aarch64.dmg` | Right-click the app → **Open** (it isn't notarized yet), or `xattr -cr /Applications/Focusbox.app` once |
| **Windows 11** | `Focusbox_*_x64-setup.exe` | SmartScreen may warn — **More info → Run anyway** (unsigned, not unsafe) |

Or skip installing and [use it in your browser](https://app.focusbox.net).

## Private by default, synced if you want

- **Local-first** — no account needed. Your tasks and notes live in a single file
  on your own disk, and stay there unless you turn on sync or connect one of the
  services below.
- **Nothing watching** — no analytics, no telemetry, no productivity grades.
- **Optional sync** — $2/mo (or $20/yr) keeps your devices in step,
  **end-to-end encrypted**: your tasks, notes and settings are encrypted on your
  device, and the server never sees your password or keys. It can see your email
  address and subscription, when something was last saved and how large it is, and
  the internet address you connect from, but never the text. Turn it on in the app
  under **Settings → Account**. The app is fully usable without it, forever.

In the desktop app you can also connect Todoist, Google Calendar and Claude. All
three are off until you add them, and this is what each one gets:

- **Todoist**: the tasks and comments you add, change, tick or delete in Focusbox,
  the small steps it adds as subtasks, and what you park for later.
- **Google Calendar**: the events you add, move or delete in Focusbox. If you drag a
  task onto the day, its title becomes the event's name.
- **Claude** (with your own API key and the Today view on): your Todoist tasks with
  their project, labels, priority, dates and length, to sort them, and one task at a
  time, with its first step if it has one, to write its small steps. From your notes,
  only a line you pick with "Do this". If you turn on topics, the titles and projects
  of upcoming tasks. When you ask a question, also that question, the chat so far,
  and the names and times of the rest of today's events.

The desktop app also checks GitHub for updates, when it starts and every 30 minutes.

## Built with

[Tauri 2](https://tauri.app) (Rust) · [React](https://react.dev) +
TypeScript + [Vite](https://vitejs.dev) · [TipTap](https://tiptap.dev) for the
editor. One codebase builds the macOS app, the Windows app, and the web app.

## Develop / build from source

Requires [Node.js](https://nodejs.org), the [Rust toolchain](https://rustup.rs),
and platform build tools (Xcode Command Line Tools on macOS; MSVC + WebView2 on
Windows).

```bash
npm install
npm run tauri dev      # run with hot reload
npm run tauri build    # build the installable app for your OS
```

Both installers are produced in CI on every `v*` tag — see
[`.github/workflows/build-apps.yml`](.github/workflows/build-apps.yml).

## Support

Focusbox is free to use and its code is public. If it helps you focus, you can
[**support its development**](https://buy.stripe.com/00w7sNcd1aCY6lEazB6g80O) —
entirely optional, always appreciated. ♥

## License

Focusbox is **source-available** under the
[Focusbox Community License](LICENSE):

- **Use it free** — personal use and internal company use cost nothing, forever.
- **Build it yourself** — read the code, modify it, compile your own copy,
  share it for free.
- **Selling it needs a license** — commercially distributing Focusbox or any
  rebranded/white-label version of it requires a commercial agreement.
  Contact **info@focusbox.net**.

Releases up to and including v0.2.11 were published under MIT and remain
MIT-licensed.
