<p align="center">
  <img src="public/app-icons/icon-256.png" alt="Focusbox app icon" width="92">
</p>

<h1 align="center">Focusbox</h1>

<p align="center">
  <strong>Know what fits before your next meeting.</strong><br>
  A focus timer with tasks and notes. The paid plan puts your calendar and Todoist beside it.
</p>

<p align="center">
  <a href="https://github.com/mathiasthu/focusbox/releases/latest"><strong>Download for Mac and Windows</strong></a> or <a href="https://app.focusbox.net"><strong>use it in the browser</strong></a><br>
  <sub>Free, with a <a href="#free-and-paid">paid plan</a> for the calendars, Todoist, suggestions, Claude and sync · Apple silicon Mac or Windows 11 · no account needed for the free part</sub>
</p>

<p align="center">
  <a href="https://focusbox.net/#film"><img src="media/preview.gif" alt="A block of work in Focusbox, start to finish: press Start, note a thought, get asked back when you open the news, finish after 25 minutes" width="880"></a>
</p>

<p align="center">
  <a href="https://github.com/mathiasthu/focusbox/releases/latest"><img src="https://img.shields.io/github/v/release/mathiasthu/focusbox?style=flat-square&labelColor=3a3733&color=b8532a" alt="Latest release"></a>
  <a href="https://github.com/mathiasthu/focusbox/releases"><img src="https://img.shields.io/github/downloads/mathiasthu/focusbox/total?style=flat-square&labelColor=3a3733&color=b8532a" alt="Downloads"></a>
  <a href="#download"><img src="https://img.shields.io/badge/runs_on-Mac_·_Windows_·_browser-b8532a?style=flat-square&labelColor=3a3733" alt="Runs on Mac, Windows and in the browser"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-source--available-b8532a?style=flat-square&labelColor=3a3733" alt="Source-available license"></a>
</p>

<p align="center">
  <a href="https://focusbox.net">Website</a> ·
  <a href="#download">Download</a> ·
  <a href="#two-looks">Two looks</a> ·
  <a href="#private-by-default-synced-if-you-want">Privacy</a> ·
  <a href="#develop--build-from-source">Build it</a> ·
  <a href="https://discord.gg/ddG9HXYdyC">Discord</a>
</p>

Pick a task and press Start. With the paid plan Focusbox also shows how long you have before your next appointment, so you can pick something that fits. The browser version has the timer, tasks, notes and habits.

| A timer | A task list | Notes |
| --- | --- | --- |
| 30 minutes, 1 hour, 1.5 hours or 2 hours. Then add more time or stop. | Type a task, press Enter, tick it off. | One page beside the timer, with headings, lists and checkboxes. |

It saves as you type, follows your light or dark theme and comes in twelve accent colours. There are eleven sounds for when the time is up, off by default. Markdown shortcuts work in the notes (`#`, `-`, `1.`, `[ ]`). On a Mac the countdown also shows in the menu bar.

The clip shows the new look, and [you can switch](#two-looks) to the classic one. [Watch the whole film, with sound](https://focusbox.net/#film) or [download the MP4](media/focusbox-film.mp4).

## Extras, all off until you switch them on

The nudge and habits are free. The rest is in [the paid plan](#free-and-paid).

| | What it adds | Where |
|---|---|---|
| **Todoist, Google Calendar and iCloud Calendar** | Paid plan. Today's tasks and appointments beside the timer, and a suggestion for your next task, from Todoist. Drag it to a time and it goes in your calendar. | Mac, Windows |
| **A nudge when you drift** | Free. If you've been in another app or site for 30 seconds, Focusbox asks whether it's part of the task. Quiet during Zoom and Google Meet calls. | Mac |
| **Ask Claude** | Paid plan. Plan an afternoon or split a task into small steps. It needs your own Claude API key, which Anthropic charges for. Nothing changes in your calendar or Todoist until you press a button. | Mac, Windows |
| **Habits** | Free. A short daily list with a dot for each day. | Mac, Windows, browser |
| **Sync** | Paid plan. The same tasks, notes, settings and habits on every computer, and the checklist from your notes on your phone. End-to-end encrypted. | Mac, Windows, browser |

<a name="whats-free-and-what-wont-be"></a>

## Free and paid

The timer, tasks, notes, habits and the nudge "Is this part of the task?" on a Mac are free, without an account.

The paid plan adds Google Calendar, iCloud Calendar, Todoist, suggestions for your next task, Ask Claude and sync. Before you buy it:

- You need an account. Signing in with the plan also starts sync.
- It renews by itself until you cancel. You can cancel at any time.
- The calendars, Todoist, suggestions and Ask Claude work in the Mac and Windows app. In the browser the plan only adds sync.
- Suggestions need Todoist. Ask Claude needs your own API key, and Anthropic charges you for that separately.
- Google hasn't checked Focusbox yet. It shows a warning when you connect Google Calendar, and only 100 new people can connect until it has. Try it right after you buy, while you can still get your money back.
- If you live in the EU, you can get your money back within 14 days after your first payment. Anywhere else you have 48 hours. Use the [withdrawal form](https://focusbox.net/withdraw). The [terms](https://focusbox.net/terms#refunds) have the whole rule.

It costs **$7 a month or $60 a year**. The yearly plan starts with 7 free days if your account hasn't had the plan before. You buy it in the app, under **Settings → Account and plan**.

## Two looks

| Classic | New |
|---|---|
| <img src="media/classic.png" width="430" alt="Classic: a ring timer and task list on the left, notes on the right" /> | <img src="media/new.png" width="430" alt="New: the next task with a round Start button, your day on the left, notes on the right" /> |

The new look shows one task and a round Start button. From v0.2.81 Focusbox opens in it, unless you picked a look yourself; earlier versions open in the classic one. To switch, go to **Settings → General → Focusbox version** and restart. Your notes, tasks and settings stay the same.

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
- **Optional sync** is part of the paid plan and keeps your devices in step,
  **end-to-end encrypted**: your tasks, notes, habits and settings are encrypted on
  your device, and the server never sees your password or keys. It can see your email
  address and subscription, when something was last saved and how large it is, and
  the internet address you connect from, but never the text. It starts when you sign
  in with the plan under **Settings → Account and plan**. You don't need it to use the app.

<details>
<summary><b>What Todoist, Google Calendar, iCloud and Claude get when you connect them</b></summary>

With the paid plan you can connect Todoist, Google Calendar, iCloud Calendar and Claude
in the desktop app. All are off until you add them, and this is what each one gets:

- **Todoist**: the tasks and comments you add, change, tick or delete in Focusbox,
  the small steps it adds as subtasks, and what you park for later.
- **Google Calendar**: the events you add, move or delete in Focusbox. If you put the
  suggested task on the day, its title becomes the event's name.
- **iCloud Calendar**: the same, with your Apple Account email and an app-specific
  password that you make at account.apple.com. Focusbox keeps it in the Mac's Keychain or
  the Windows Credential Manager, sends it only to Apple's calendar servers, and refuses
  anything that looks like your normal Apple password. It shows iCloud calendars, not the
  other accounts in the Mac's Calendar app.
- **Claude** (with your own API key and the Today view on): your Todoist tasks with
  their project, labels, priority, dates and length, to sort them. In the classic look
  also the three tasks you confirm, to write their small steps, unless you turn that
  off. Since v0.2.70 nothing from your notes. If you turn on topics, the titles and
  projects of upcoming tasks. When you ask a question, also that question, the chat so
  far, and the names and times of the rest of today's events.

</details>

Focusbox is not created by, affiliated with, or supported by Todoist.

The desktop app also checks GitHub for updates, when it starts and every 30 minutes.

## Develop / build from source

[Tauri 2](https://tauri.app) (Rust), [React](https://react.dev), TypeScript, [Vite](https://vitejs.dev) and [TipTap](https://tiptap.dev) for the editor. One codebase builds the macOS app, the Windows app and the web app.

<details>
<summary><b>Build it yourself</b></summary>

Requires [Node.js](https://nodejs.org), the [Rust toolchain](https://rustup.rs),
and platform build tools (Xcode Command Line Tools on macOS; MSVC + WebView2 on
Windows).

```bash
npm install
npm run tauri dev      # run with hot reload
npm run tauri build    # build the installable app for your OS
```

Both installers are produced in CI on every `v*` tag, see
[`.github/workflows/build-apps.yml`](.github/workflows/build-apps.yml).

</details>

## Support

If Focusbox helps you, you can [chip in for its development](https://buy.stripe.com/00w7sNcd1aCY6lEazB6g80O).

## License

Focusbox is **source-available** under the
[Focusbox Community License](LICENSE):

- **Use the code free** — today's code costs nothing for yourself or inside your company. Parts added later for the paid plan may get other terms.
- **Build it yourself** — read the code, modify it, compile your own copy,
  share it for free.
- **Selling it needs a license** — commercially distributing Focusbox or any
  rebranded/white-label version of it requires a commercial agreement.
  Contact **info@focusbox.net**.

Releases up to and including v0.2.11 were published under MIT and remain
MIT-licensed.
