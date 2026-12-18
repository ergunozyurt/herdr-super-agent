# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.1] - 2026-12-18

### Changed

- Herdr now shows the Super Agent layout as “Super Agent” instead of its file name, `super-agent-main`. Existing verified layouts are renamed the next time Herdr starts. For others, see [Follow Herdr](docs/setup.md#follow-herdr). A different name you set yourself is kept.

### Fixed

- Installation receipts written by v0.6.0 stopped matching after a restart or macOS update, so following Herdr's layout, updating and uninstalling all failed with "Invalid or substituted receipt". Receipts now use stable file identities. Running the updater from this release reads a v0.6.0 receipt and keeps every file, layout, skill folder and inbox claim it can still prove.

## [0.6.0] - 2026-12-13

### Added

- Preview removal with `herdr-super-agent uninstall --dry-run`. Uninstall restores the source layout when needed and keeps inbox data by default. Use `--purge` instead for separately confirmed deletion of verified inbox data.
- Update in place from a new checkout with `node mods/super-agent/setup.mjs --update super-agent`. Setup records an installation receipt. Unchanged v0.5.0 installs can update without claiming ownership of older layouts, skills, launchers or data.
- **Super Agent → Give feedback on GitHub…** opens the public issue chooser after confirmation. No inbox data or reports are sent automatically.

### Changed

- Follow the Sign-in example in three new README screenshots. Detailed setup, recovery, agent commands and contribution instructions now have separate guides.

### Fixed

- Preserve source layout numbers on install so Herdr's rounding during cloning doesn't cause a false edit warning.
- Retarget both shipped palette commands on renamed catalog installations.

## [0.5.0] - 2026-12-13

### Added

- Cycle through requests that need you with **Super Agent → Next request** while the Agents panel is shown. A **Draft** label marks unfinished replies.
- Agents are prompted to ask open questions by default, with optional choices and a recommendation for clear alternatives. Use ↑/↓ to highlight a choice and Enter to send it immediately. Start typing to use the regular reply editor below the gold divider instead.

### Changed

- Hide a thread with Esc even while Herdr Core waits to deliver a reply. The editor stays read-only during delivery. If delivery cannot be confirmed, Super Agent warns you to check the agent before retrying.
- Show how separate drafts work in the gallery preview, and put session enablement and a first request at the top of the installation guide.

## [0.4.0] - 2026-12-13

### Fixed

- Setup and automatic layout updates now recognise the Agents panel in Herdr's new default layout (0.1.19 and later). The sidebar check no longer reports “current” based on an unused copy of the old Agents mod.

### Changed

- Follow Herdr 0.1.21's Agents list, including agent counts, helper folding and pin feedback. Requests stay visible when helpers are folded. Tested with Herdr Core 0.1.23.
- Update the bundled pi-tui reply editor and Markdown renderer from 1.5.0 to 1.10.0.

## [0.3.3] - 2026-11-23

### Added

- On macOS, Herdr's Dock icon shows how many requests wait on you (unread, or waiting for your reply). It clears when none do.

### Fixed

- `herdr-app check` no longer runs Super Agent's sidebar for real: it used to claim pending notifications, so their toasts never showed, and could rebuild a layout.

## [0.3.2] - 2026-11-23

### Changed

- Super Agent's Agents sidebar now follows Herdr 0.1.17's: a kept sub-agent shows its own "done" without pulling a working parent out of Working, a title that starts with an emoji keeps it, and the narrow rail marks the agent you're on. Herdr 0.1.16 still works.

## [0.3.1] - 2026-11-18

### Fixed

- The Enable and Disable dialogs say "Enable Super Agent?" or "Disable Super Agent?" with the agent's name on its own line, cut to one line. The name now often includes the agent's session title, which wrapped the old title over three lines.

## [0.3.0] - 2026-11-18

### Added

- Super Agent's layout follows Herdr. Each time Herdr starts, a `super-agent-<layout>` clone whose source layout Herdr changed is rebuilt from it, if you have not edited the clone; a toast says so. An edited clone is left alone, and `herdr-super-agent follow-herdr --layout <clone> --refresh-layout` rebuilds it, keeping the old file. A rebuild Herdr rejects, or that cannot be checked with `herdr-app status`, is put back with a toast. Rerunning setup catches an unedited clone up too; `setup.mjs --refresh-layout` rebuilds an edited one.
- A toast says when Herdr ships a different Agents sidebar than the one Super Agent's follows, or asks you to update an older Herdr.

### Changed

- Herdr app 0.1.16 or newer is now required.
- Super Agent's Agents sidebar now follows Herdr 0.1.16's (was 0.1.11): pins are shared through terminal labels, a kept sub-agent is listed once under its parent, a title keeps its leading bracket, agents sharing a tab show their own titles, a tab Herdr named follows its agent's session title, clicking a listed sub-agent focuses it, and a viewed done agent leaves Done at once.

## [0.2.2] - 2026-11-16

### Fixed

- Enabling Super Agent works with Herdr Core 0.1.21, which holds a message while you have unsent text in the agent's prompt. The enable and disable dialogs close at once and finish in the background; the agent's menu shows the change in progress, and a toast names the agent if it fails. Previously enabling failed with "Herdr Core did not answer before the timeout."
- An agent that switches between idle and working while Herdr Core holds a message no longer refuses it ("… is working, not idle"): Super Agent checks the agent again and retries.
- A new agent started in the terminal of an enabled one no longer shows the `S` badge, so Disable no longer says it is already disabled.
- Replies held by Herdr Core are no longer marked undelivered while still being sent, and a send that times out says the message may still arrive instead of asking you to try again.

## [0.2.1] - 2026-11-03

### Changed

- Agents now load the Super Agent policy before ending a turn that leaves something for the person to answer, not only before an explicit question, so offers like "Want me to also…?" at the end of a summary go through Super Agent too.

## [0.2.0] - 2026-11-03

### Changed

- The thread's reply editor is now [pi-tui](https://github.com/earendil-works/pi)'s Editor, vendored into the mod (no install step, no network): terminal editing keys, undo (Ctrl+-), yank (Ctrl+Y), wide-character widths, and `/resolve` autocomplete. ([#1](https://github.com/ergunozyurt/herdr-super-agent/issues/1))
- Thread messages wrap at word boundaries without inserting newlines, so copying a wrapped paragraph gives one line. ([#1](https://github.com/ergunozyurt/herdr-super-agent/issues/1))
- Agent messages render as markdown; your messages are shaded blocks; the per-message author and time lines are gone.
- Node 22.19 or newer is required (pi-tui's minimum).

### Added

- Ctrl+V pastes a clipboard image into a reply on macOS: it is saved under Super Agent's data folder, shown as `[image N]` in the draft, and the agent receives the file path. ([#2](https://github.com/ergunozyurt/herdr-super-agent/issues/2))

## [0.1.0] - 2026-11-02

### Added

- Per-session opt-in: enable or disable Super Agent for one main agent from its context menu; disabling tells the agent first and retires its active requests.
- `herdr-super-agent` commands for agents (`register`, `ask`, `append`, `resolve`) with session registration for Pi, Claude Code and Codex.
- Requests nested beneath their main agent in the Agents panel, coloured by state: new, waiting for you, waiting for the agent.
- One toast and Herdr's "blocked" sound per new request or follow-up, respecting Herdr's sound settings.
- A thread terminal per request, shown in a dialog over the current tab, with native scrollback, a multi-line editor with terminal-style keys and drafts saved as you type.
- Replies delivered only to the origin agent's current verified process, tagged `[super-agent reply request=… message=…]`; either side can resolve, and a follow-up reopens.
- Requests hide when the origin process disappears and are restored lazily when the same resumed session runs its next command.
- Setup helper that clones your layout with Super Agent's Agents panel, writes the launcher and optionally installs the communication skill; all data stays in a local SQLite database with no network requests.
