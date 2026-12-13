# Super Agent

An agent inbox for [Herdr](https://herdr.dev). Each question from your main agent gets a separate thread and a saved draft. Start a reply, answer another request, then come back to exactly what you were typing.

## Quick start

Use a local Pi, Claude Code or Codex session in Herdr 0.1.16+ with herdr-core and Node.js 22.19+. Ask your agent in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ergunozyurt/herdr-super-agent
```

Setup [clones your layout and installs a launcher and skills](#what-it-runs-and-changes-on-your-machine) after you approve. No new account or external service is needed. [Manual install](#install) · [Update](#update) · [Uninstall](#uninstall)

1. In **Agents**, right-click a main agent → **Enable Super Agent**. Confirm and wait for **…** to become **S**. Only that session is enabled.
2. Try telling it: *Use Super Agent to ask me whether I want a short or detailed summary.*
3. Open the request beneath the agent. Type a draft, press **Esc**, then reopen it. **Enter** sends your reply to that agent.

![Two questions from the same agent, each with a separate draft](preview.png)

## Feedback

[Report a bug](https://github.com/ergunozyurt/herdr-super-agent/issues/new?template=bug_report.yml) · [Suggest an improvement](https://github.com/ergunozyurt/herdr-super-agent/issues/new?template=feature_request.yml)

Issues are public. Leave out private code, paths, names, requests and credentials.

With the Agents panel shown, choose **Super Agent → Give feedback on GitHub…** in the command palette. Your browser contacts GitHub only when you select **Open GitHub**. Super Agent sends no report or inbox data.

## See it in action

One main agent (the lead) coordinates three child agents. Their reports go to the lead. Only questions the lead explicitly sends you appear in your inbox.

<details>
<summary>Follow a real session in six screenshots</summary>

**1. One lead, three repos.** Each project gets its own agent. The lead coordinates them.

![The lead agent with Super Agent enabled and one child agent per repository](docs/images/01-lead.png)

**2. The noise stays with the lead.** Child reports land in its terminal. You get one toast: a decision.

![Child reports in the lead's terminal, a new request under the lead and its toast](docs/images/02-toast.png)

**3. Answer in its own thread.** Options laid out, your reply typed in peace. The next request waits behind it.

![A request thread with options and a drafted reply, while another request waits in the sidebar](docs/images/03-thread.png)

**4. The reply lands with its ID.** The lead picks it up mid-work and passes it on.

![The reply delivered into the lead's conversation with its request ID](docs/images/04-delivered.png)

**5. Routine questions never reach you.** The lead answers what it can. Three repos, three decisions, one inbox.

![The lead answering a child's routine question itself while three requests wait](docs/images/05-routine.png)

**6. Resolved means gone.** Answered requests disappear. The next decision is already waiting.

![The lead's summary with only one open request left in the sidebar](docs/images/06-resolved.png)

</details>

## What it does

- Lets the person explicitly enable or disable Super Agent for one main agent session from that agent's context menu; other agents remain unchanged. Disabling tells the agent first, retires active requests, and rejects later Super Agent commands until re-enabled.
- Nests requests beneath the main agent that opened them, coloured by state: new, waiting for you, waiting for the agent. Folding the agent’s helpers hides its child terminals but leaves requests visible.
- Marks requests with saved text **Draft**. With the Agents panel shown, use **Super Agent → Next request** in the command palette to cycle through live requests that need you. Switching keeps each draft in its own thread.
- Raises one toast and Herdr's "blocked" sound for each new request or follow-up, respecting Herdr's sound settings.
- Opens each request's thread in its own terminal, shown in a dialog over the current tab: native scrollback, agent messages rendered as markdown, a multi-line [pi-tui](https://github.com/earendil-works/pi) editor with terminal-style keys and undo, image paste with Ctrl+V (macOS), and drafts saved as you type. Long lines wrap at words without inserting newlines, so copied paragraphs stay whole. Esc hides it. A successful reply normally hides the dialog; **keep** leaves it visible as a tab. The thread stays until the request is resolved.
- When the agent offers choices, **↑/↓** highlights one and **Enter sends it immediately**. Start typing or paste to switch to **Custom reply** in the regular editor below the gold divider. Enter sends your text instead. A recommendation is just a label.
- While Herdr Core waits to deliver a reply, the editor is read-only. **Esc** hides the dialog without cancelling delivery. A failed send keeps your draft. If delivery times out, check the agent before sending again: the reply might still arrive.
- Lets either side resolve. The agent is told when you resolve and can reopen the request by following up.
- Hides requests and ends their thread terminals when the origin process disappears, while preserving messages and drafts; the same resumed enabled session restores them lazily on its next Super Agent command.
- Delivers replies only to the origin agent's current verified process, never forcing input into a blocked agent or a bare shell.

## Requirements

- Herdr app 0.1.16 or newer, and herdr-core
- Node.js 22.19 or newer (`node:sqlite`, and pi-tui's minimum)
- Local agents: Pi, Claude Code or Codex

## Install

To install by hand instead of using the [quick start](#quick-start), run these commands from a clone of this repository:

```bash
cp -R mods/super-agent ~/.config/herdr-app/mods/super-agent
node --no-warnings=ExperimentalWarning ~/.config/herdr-app/mods/super-agent/setup.mjs --install-skill
```

Copying the folder is not enough; setup must run. It clones your shown layout to `super-agent-<layout>`, swaps in Super Agent's Agents panel and switches to the clone, leaving the original layout untouched. If any step fails, it switches back and removes the clone. Then right-click a main agent in the Agents sidebar and enable Super Agent.

**Following Herdr.** Herdr never updates a cloned layout, so Super Agent does: each time Herdr starts, the sidebar checks every `super-agent-<layout>` against the layout it was cloned from. If Herdr changed that layout and you did not edit the clone, the clone is rebuilt from it with Super Agent's Agents panel swapped in, and a toast says so. If you edited the clone, it is left alone and a toast tells you to run `herdr-super-agent follow-herdr --layout super-agent-<layout> --refresh-layout`, which rebuilds it and keeps your old file as `super-agent-<layout>.json.old-<time>`. If Herdr reports an error for a rebuilt layout, or Super Agent cannot ask it, the old layout is put back and a toast says why; a toast also says when the source layout is gone. Super Agent's Agents panel is its own copy of Herdr's; when Herdr ships a newer Agents panel than the one Super Agent follows, a toast says Super Agent's lacks those changes until Super Agent is updated.

## Update

1. Replace the files in the existing mod folder, keeping its name:

   ```bash
   rm -rf ~/.config/herdr-app/mods/super-agent
   cp -R mods/super-agent ~/.config/herdr-app/mods/super-agent
   ```

2. With the installed `super-agent-<layout>` layout shown, rerun setup:

   ```bash
   node --no-warnings=ExperimentalWarning ~/.config/herdr-app/mods/super-agent/setup.mjs --install-skill
   ```

Setup recognises its own Agents panel and reuses that layout instead of cloning again, catching it up with any change Herdr made to its source layout unless you edited it (add `--refresh-layout` to rebuild it anyway, keeping the old file). It keeps the launcher and updates the skills. Do not install a second copy: a folder renamed to `super-agent-2` is a separate mod with its own empty database. Request history and drafts live outside the mod folder, so they persist across updates.

## Uninstall

1. Disable Super Agent on each enabled agent (right-click → **Disable Super Agent**) so it stops sending requests.
2. Switch back to your original layout:

   ```bash
   herdr-app do layout.switch --name <original-layout>
   ```

3. Remove the cloned layout, the mod and the launcher:

   ```bash
   rm -f ~/.config/herdr-app/layouts/super-agent-<original-layout>.json \
         ~/.config/herdr-app/layouts/.state/super-agent-<original-layout>.json
   rm -rf ~/.config/herdr-app/mods/super-agent
   rm -f ~/.local/bin/herdr-super-agent
   ```

4. If you installed the skills, remove them:

   ```bash
   rm -rf ~/.pi/agent/skills/super-agent ~/.claude/skills/super-agent ~/.codex/skills/super-agent
   ```

5. **Warning: this deletes your request history and unsent drafts permanently.** Only if you want them gone, remove the local data:

   ```bash
   rm -rf ~/.config/herdr-app/data/super-agent
   ```

If you set `HERDR_APP_HOME`, use it in place of `~/.config/herdr-app`. If the catalog renamed the folder, use that name in place of `super-agent`.

## What it runs and changes on your machine

- **Runs:** Node, and Herdr's `hc` and `herdr-app` commands; `osascript` on macOS when you paste an image with Ctrl+V. The mod makes no network requests. For [feedback](#feedback), it asks your system to open the browser (using `open` or `xdg-open` if the native action is unavailable).
- **Attachments:** pasted images are saved as PNG under `~/.config/herdr-app/data/super-agent/attachments/<request>/`.
- **Layout:** setup writes a new `~/.config/herdr-app/layouts/super-agent-<layout>.json` clone; it never edits the source layout. When Herdr changes the source layout, the mod rewrites that clone (only if you have not edited it) and remembers the source it was built from in `~/.config/herdr-app/data/super-agent/layout-bases/`.
- **Data:** a SQLite database at `~/.config/herdr-app/data/super-agent/inbox.sqlite` holds requests, messages, drafts and enabled sessions.
- **Launcher:** `~/.local/bin/herdr-super-agent`, pinned to the Node and Herdr app home that ran setup. Setup refuses to overwrite a different file at that path.
- **Skills (with `--install-skill`):** `~/.pi/agent/skills/super-agent/SKILL.md`, `~/.claude/skills/super-agent/SKILL.md` and `~/.codex/skills/super-agent/SKILL.md`. Setup refuses to overwrite a skill there that is not Super Agent's.
- **Agent terminals:** replies are sent with `hc send`, never forced. Delivery is fenced by terminal, app, foreground PID and agent status. Provider session IDs correlate resumed sessions; they are not authentication.

## For agents

After the person enables Super Agent for the session, run the registration command from the agent's own tool environment:

```bash
herdr-super-agent register
herdr-super-agent ask --title "Release notes" --body "What should the release headline say?"
herdr-super-agent append <request> --body "Where should the headline appear?" \
  --choices '["Changelog only","Changelog and blog"]'
herdr-super-agent resolve <request>
```

Default to a free-text reply, especially for wording, feedback or explanations. Only offer choices when a short list of alternatives helps. Both `ask` and `append` accept optional `--choices` (2–6 distinct single-line replies of up to 100 characters each) and an optional 1-based `--recommend` index. Always include the question in `--body`. Labels must be unique after trimming. Control characters, the `/resolve` command and `[image N]` markers are reserved. The person can send a custom reply instead.

Only enabled top-level agents can open requests. Session registration uses `PI_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, or Codex's root `CODEX_SESSION_ID`; Codex also requires `CODEX_THREAD_ID` to match so internal descendants cannot contact the user. A recognized provider process without its metadata is rejected. Agent apps without a session integration retain the legacy process-bound behavior for compatibility. Replies arrive as `[super-agent reply request=… message=…]` followed by the text.

## Known limits

- Local agents only; remote machines are not supported.
- Session enablement recognises Pi, Claude Code and Codex.
- Claude Code continuity needs an explicit `--resume <session-id>`; bare `--continue` or the resume picker is not supported.
- Codex is supported as Herdr runs it, with `--no-daemon`; replies go through the terminal, not Codex's daemon-only queue command.
- Delivered means the reply was submitted to the agent, not that the agent understood it.
- Setup needs a shown layout with exactly one shipped Agents panel: the `agents` part of `sheet-side` (the default since Herdr 0.1.19) or the standalone `agents` block.
- Image paste (Ctrl+V) works on macOS only for now.
- A reply's leading spaces are trimmed when it is sent (pi-tui trims submitted text).

## Contributing

Run before opening a pull request:

```bash
npm run check                                       # fast tests and syntax checks
npm run test:e2e                                    # real terminal tests; run inside Herdr
herdr-app check ~/.config/herdr-app/mods/super-agent
```

- Report your Herdr app and herdr-core versions (`herdr-app --version`, `hc --version`) and your OS with pull requests.
- Include a screenshot for any visible change, with no private agent names, projects or terminal content.
- Keep `RECIPE.md` in step with any user-visible behaviour change.
- Tests belong in `test/`, not in `mods/super-agent/`.
- After a Herdr update, run `npm run follow-herdr`. It checks that `main` still uses `sheet-side` for Agents and compares its `agents.js` with our merge base. If the list changed, run `npm run follow-herdr -- --merge`, review `mods/super-agent/agent-list.js`, then test the installed mod in Herdr.
- pi-tui is vendored, not installed. To update it, bump `@earendil-works/pi-tui` in `package.json` (Dependabot opens that PR), run `npm run vendor`, then `npm run check` and a try in Herdr. CI's `npm run vendor:check` fails while `vendor/` and the pin disagree.

## Repository layout

- `mods/super-agent/` — the complete catalog mod and setup helper
- `mods/super-agent/vendor/` — vendored pi-tui and its dependencies, with `MANIFEST.json`
- `scripts/vendor.mjs` — refreshes or checks `vendor/`
- `test/` — fast protocol/thread/store tests and isolated Herdr terminal tests
- `RECIPE.md` — the Herdr Mods catalog build brief
- `preview.png` — the catalog preview image
- `docs/images/` — README screenshots
- `mods/super-agent/NOTICE` — attribution for the Agents view derivative

## License

Apache-2.0; see `LICENSE`. The Agents view is derived from Herdr's Apache-2.0 `sheet-side` and `agents` mods; retain `LICENSE` and `mods/super-agent/NOTICE` in redistributed copies.

## Credits

The reply editor, key handling and markdown rendering come from [pi-tui](https://github.com/earendil-works/pi) by Mario Zechner (MIT), with [marked](https://github.com/markedjs/marked), [marked-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) and [get-east-asian-width](https://github.com/sindresorhus/get-east-asian-width) (all MIT; marked also carries the BSD terms of the original Markdown). Their licences are kept in `mods/super-agent/vendor/node_modules/`.
