<div align="center">

<a href="https://focusbox.net"><img src="media/banner.png" width="880" alt="Focusbox. Know what fits before your next meeting." /></a>

[**Website**](https://focusbox.net) · [**Use it in the browser**](https://app.focusbox.net) · [**Download**](https://github.com/mathiasthu/focusbox/releases/latest) · [**Discord**](https://discord.gg/ddG9HXYdyC)

[![Latest release](https://img.shields.io/github/v/release/mathiasthu/focusbox?style=flat-square&labelColor=171410&color=10273A)](https://github.com/mathiasthu/focusbox/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/mathiasthu/focusbox/total?style=flat-square&labelColor=171410&color=10273A)](https://github.com/mathiasthu/focusbox/releases)
[![Mac and Windows](https://img.shields.io/badge/runs_on-Mac_·_Windows_·_browser-10273A?style=flat-square&labelColor=171410)](#download)

</div>

A small app with your calendar, your tasks and a focus timer. It shows how long you have, you pick something that fits and press Start. Free for Mac and Windows. The browser version has the timer, tasks and notes.

<a href="https://focusbox.net/#film"><img src="media/preview.gif" width="880" alt="A block of work in Focusbox, start to finish" /></a>

[Watch the whole film, with sound](https://focusbox.net/#film) or [download the MP4](media/focusbox-film.mp4). It shows the new look. The app opens in the classic look, and [you can switch](#two-looks).

## What you get

- **A timer.** 30 minutes, 1 hour, 1.5 hours or 2 hours. When it's up, add more time or stop. There are eleven sounds if you want one, off by default.
- **A task list.** Type a task, press Enter, tick it off.
- **Notes.** One page beside the timer, with headings, lists and checkboxes. Markdown shortcuts work (`# `, `- `, `1. `, `[ ] `).

It saves as you type, follows your light or dark theme and comes in twelve accent colours. On a Mac the countdown also shows in the menu bar.

## Extras, all off until you switch them on

| | What it adds | Where |
|---|---|---|
| **Todoist and Google Calendar** | Today's tasks and appointments beside the timer. Drag the suggested task to a time and it goes in your calendar. | Mac, Windows |
| **A nudge when you drift** | If you've been in another app or site for 30 seconds, Focusbox asks whether it's part of the task. Quiet during Zoom and Google Meet calls. | Mac |
| **Ask Claude** | Plan an afternoon or split a task into small steps. It needs your own Claude API key, which Anthropic charges for. Nothing changes in your calendar or Todoist until you press a button. | Mac, Windows |
| **Habits** | A short daily list with a dot for each day. | Mac, Windows, browser |
| **Sync** | The same tasks, notes, settings and habits on every computer, and the checklist from your notes on your phone. End-to-end encrypted, $2 a month or $20 a year. | Mac, Windows, browser |

## Two looks

| Classic | New |
|---|---|
| <img src="media/classic.png" width="430" alt="Classic: a ring timer and task list on the left, notes on the right" /> | <img src="media/new.png" width="430" alt="New: the next task with a round Start button, your day on the left, notes on the right" /> |

Focusbox opens in the classic look. For the new one, with one task and a round Start button, go to **Settings → General → Focusbox version** and restart. Your notes, tasks and settings stay the same.

## Download

**[Get the latest release](https://github.com/mathiasthu/focusbox/releases/latest)**

| | File | The first time you open it |
|---|---|---|
| **Mac** (Apple Silicon) | `Focusbox_*_aarch64.dmg` | Try to open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. It isn't notarized by Apple yet. In Terminal, `xattr -cr /Applications/Focusbox.app` does the same. |
| **Windows 11** | `Focusbox_*_x64-setup.exe` | If SmartScreen warns, choose **More info → Run anyway**. The installer isn't signed yet. |

After that it keeps itself up to date. Or skip the install and [use it in the browser](https://app.focusbox.net).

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
- **Google Calendar**: the events you add, move or delete in Focusbox. If you put the
  suggested task on the day, its title becomes the event's name.
- **Claude** (with your own API key and the Today view on): your Todoist tasks with
  their project, labels, priority, dates and length, to sort them. In the classic look
  also the three tasks you confirm, to write their small steps, unless you turn that
  off. Since v0.2.70 nothing from your notes. If you turn on topics, the titles and
  projects of upcoming tasks. When you ask a question, also that question, the chat so
  far, and the names and times of the rest of today's events.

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

Focusbox is free. If it helps you, you can [chip in for its development](https://buy.stripe.com/00w7sNcd1aCY6lEazB6g80O).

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
