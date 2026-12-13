# Super Agent

Each question from your main agent gets its own thread and saved draft. Start a reply in [Herdr](https://herdr.dev), answer another question, then pick up where you left off.

## Quick start

<a id="requirements"></a>

You’ll need Herdr 0.1.16+ with herdr-core, Node.js 22.19+ and a **local** Pi, Claude Code or Codex session.

<a id="install"></a>

Ask your agent in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/ergunozyurt/herdr-super-agent
```

<a id="what-it-runs-and-changes-on-your-machine"></a>

**What changes on your machine:** Before you approve, [review the files setup writes](docs/setup.md#files-and-locations). Setup switches to a copy of your layout, installs a launcher and agent skills, and saves an installation receipt. It doesn’t enable any sessions.

1. In **Agents**, right-click your main agent and choose **Enable Super Agent**. Confirm and wait for **…** to become **S**.
2. Try asking: *Use Super Agent to ask me whether I want a short or detailed summary.*
3. Open the request under your agent. Start typing, press **Esc**, then reopen it. Your draft is still there. Press **Enter** to send it.

[Manual install](docs/setup.md#manual-install) · [Update](#update) · [Uninstall](#uninstall) · [Feedback](#feedback)

![Two questions from the same agent, each with a separate draft](preview.png)

## See it in action

### Two questions, two drafts

Start a reply, press Esc and open the next request. Each draft stays with its question.

![“Invite only?” and “Keep Google login?” are both marked Draft under Web · Sign-in](docs/images/sign-in-drafts.png)

### Choose an answer or type your own

When the agent offers choices, use ↑/↓ and press Enter to send. Start typing to write a custom reply instead.

![“Only people with an invite” is highlighted above two other choices and the Custom reply editor](docs/images/sign-in-choice.png)

### One answer sent, one draft saved

The agent gets your answer. Your unfinished reply about Google login is right where you left it.

![The agent confirms that sign-up requires an invite. “Keep Google login?” still has a Draft label.](docs/images/sign-in-delivered.png)

<a id="what-it-does"></a>
<a id="known-limits"></a>

## Everyday use

- **Switch questions.** With **Agents** visible, choose **Super Agent → Next request** in the command palette. **Draft** marks replies you’ve started.
- **Reply in your own words.** Free text is the default. If there are choices, **Enter sends the highlighted answer immediately**. Type to switch to **Custom reply**. Image paste: **Ctrl+V** on macOS only.
- **Waiting for delivery?** **Esc** hides the thread without cancelling the send. If delivery times out, check the agent’s conversation before retrying. Your reply may still arrive.
- **Done?** You or the agent can resolve a request. A follow-up brings it back.

## Privacy and local data

Super Agent [stores your inbox and pasted images locally](docs/setup.md#files-and-locations). It uses session IDs to recognise a [resumed session](docs/agents.md#session-identity) and sends replies only to the agent that asked. Your agent’s own privacy settings still apply.

## Update

Show your Super Agent layout and let pending replies finish. [Check the installed folder name](docs/setup.md#update) if Herdr renamed it. From a **new checkout**, run:

```bash
node mods/super-agent/setup.mjs --update super-agent
```

This updates verified files in place and keeps your inbox. If a file doesn’t match, [check it before retrying](docs/setup.md#update).

## Uninstall

To stop using Super Agent for just one session, right-click the agent and choose **Disable Super Agent**. This closes its open requests without uninstalling the mod.

To uninstall, let replies finish, disable each enabled agent and preview the changes:

```bash
herdr-super-agent uninstall --dry-run
```

**History, drafts and images are kept by default.** Review the paths, then run `herdr-super-agent uninstall` and type `UNINSTALL` to confirm.

**Deleting inbox data is permanent.** If you want that too, [preview `--purge` before uninstalling](docs/setup.md#permanently-delete-inbox-data). If an older layout blocks removal, [archive it safely](docs/setup.md#manual-recovery).

## Feedback

[Report a bug](https://github.com/ergunozyurt/herdr-super-agent/issues/new?template=bug_report.yml) · [Suggest an improvement](https://github.com/ergunozyurt/herdr-super-agent/issues/new?template=feature_request.yml)

Issues are public. Leave out private code, paths, names, requests and credentials.

With the Agents panel shown, choose **Super Agent → Give feedback on GitHub…** in the command palette. Your browser contacts GitHub only when you select **Open GitHub**. Super Agent sends no report or inbox data.

## For agents

[Register a session, ask a question or follow up](docs/agents.md).

## Contributing

<a id="repository-layout"></a>

[Run tests and prepare a pull request](CONTRIBUTING.md) · [Repository layout](CONTRIBUTING.md#repository-layout)

## License

Apache-2.0. The Agents view is derived from Herdr’s Apache-2.0 `sheet-side` and `agents` mods. Keep the [license](LICENSE) and [notice](mods/super-agent/NOTICE) in redistributed copies.

## Credits

The reply editor, key handling and markdown rendering come from [pi-tui](https://github.com/earendil-works/pi) by Mario Zechner (MIT), with [marked](https://github.com/markedjs/marked), [marked-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) and [get-east-asian-width](https://github.com/sindresorhus/get-east-asian-width) (all MIT; marked also carries the BSD terms of the original Markdown). Their licences are kept in `mods/super-agent/vendor/node_modules/`.
