# Installing and managing Super Agent

[Manual install](#manual-install) · [File locations](#files-and-locations) · [Update](#update) · [Uninstall](#uninstall) · [Manual recovery](#manual-recovery)

## Manual install

For a first install, open Herdr 0.1.16+ with herdr-core and a local Pi, Claude Code or Codex session. Use Node.js 22.19+ and a layout with exactly one of Herdr’s own Agents panels: the `agents` part of `sheet-side` or the standalone `agents` block.

Review the [files setup writes](#files-and-locations) before proceeding. Run these commands from the root of a fresh checkout. If the destination already exists, stop and check whether you need an [update](#update) instead.

```bash
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mod="$app_home/mods/super-agent"
mkdir "$mod" &&
  cp -R mods/super-agent/. "$mod/" &&
  node "$mod/setup.mjs" --install-skill
```

Omit `--install-skill` if you manage the agent instructions yourself. Copying the mod alone isn’t enough. Setup switches to a copy of your current layout with Super Agent’s Agents panel. It leaves the source layout alone. Check the layout name in the output, then [enable a session and try your first request](../README.md#quick-start).

## Files and locations

The app home defaults to `~/.config/herdr-app`. If you set `HERDR_APP_HOME`, use the same location as the running app. Use absolute, physical paths for `HOME` and `HERDR_APP_HOME`: no `..` or symlinked directories. Run `pwd -P` inside each directory to check its physical path before copying anything. Setup and removal also reject links at protected file destinations. If you use a custom `SUPER_AGENT_DB`, stop and verify which inbox you’re managing; these commands expect the installed inbox.

These paths are relative to the app home. `<mod>` is the **installed folder name**, usually `super-agent`. `<layout>` is the full name setup reported, for example `super-agent-main` or `super-agent-main-2`.

| Path | Contents |
| --- | --- |
| `mods/<mod>/` | Installed code, including `setup.mjs` and `bin/super-agent.mjs` |
| `layouts/<layout>.json` | Super Agent layout, shown in Herdr as “Super Agent”; `cloned_from.name` identifies its source |
| `data/<mod>/layout-bases/<layout>.json` | Snapshot of the source used to recognise your edits |
| `data/<mod>/installation.json` | Installation receipt: locations, file identities and hashes, layout pairs and which files setup created |
| `data/<mod>/inbox.sqlite` | Requests, messages, drafts and session records; SQLite can create companion files here |
| `data/<mod>/attachments/<request>/` | Pasted images, saved as PNG files |

These paths are relative to **your home**, even if Herdr renamed the mod:

- `~/.local/bin/herdr-super-agent` pins the Node executable, app home and installed CLI. Make sure `~/.local/bin` is on your `PATH`.
- `--install-skill` writes `~/.pi/agent/skills/super-agent/SKILL.md`, `~/.claude/skills/super-agent/SKILL.md` and `~/.codex/skills/super-agent/SKILL.md`.

Super Agent runs Node, `hc` and `herdr-app`. On macOS, pasting an image uses `osascript`. The mod makes no network requests. If you confirm [feedback](../README.md#feedback), it opens GitHub in your browser using Herdr’s native action or, where available, `open` or `xdg-open`.

## Update

1. Check the launcher’s `HERDR_APP_HOME` and the path ending in `mods/<mod>/bin/super-agent.mjs`. Confirm that the shown layout uses that same mod. Keep its folder name: a second copy would have a different inbox.
2. Let pending replies finish. Leave that Super Agent layout open. Download the new release to a **separate checkout**, outside the installed folder.
3. From the new checkout, run the command below. If the verified folder has a different name, change only the last argument to that name, not a path.

```bash
node mods/super-agent/setup.mjs --update super-agent
```

The updater checks the release files and installation receipt before replacing files in place. It keeps the launcher, layout edits, inbox and unrelated files. It updates only skills recorded for this installation. If it reports a conflict, back up the named file and compare it with the version you installed. Don’t overwrite it or discard the receipt to bypass the check.

**Seeing “Invalid or substituted receipt” on v0.6.0?** A v0.6.0 receipt can stop matching after a restart or macOS update. Update to v0.6.1 or later as above. The updater reads the old receipt and keeps every claim it can still prove. Anything changed since is reported like any other edit.

**Coming from v0.5.0?** The updater can verify an unchanged installation against that release’s file list. The new receipt does **not** claim the old layout, launcher, skills or database. You may need to [archive the old layout](#manual-recovery) before uninstalling. If the old files cannot be verified, keep the installation intact and review the differences first.

## Follow Herdr

When Herdr starts, Super Agent checks for changes to your source layout. It rebuilds an unchanged, verified Super Agent layout from the new source. If your copy has edits or Super Agent can’t verify it, you decide whether to rebuild. Preview the check with `herdr-super-agent follow-herdr --dry-run`. Layouts from before v0.6.1 also get the shown name “Super Agent” this way. To name one that Super Agent can’t verify, check that the preview reports it as `current`, then run `herdr-super-agent follow-herdr --layout <layout> --refresh-layout` to add only the name. A layout with edits would be rebuilt from its source instead, so back it up first. A different name you set yourself is kept.

To replace an edited layout with the current source plus Super Agent’s panel, first back it up. Use its exact name from the preview, for example:

```bash
herdr-super-agent follow-herdr --layout super-agent-main-2 --refresh-layout
```

A refresh that replaces edits keeps the previous file beside the layout as `<layout>.json.old-<time>`. If the source is missing, restore it first. A warning about a newer **Agents panel** is separate: the panel ships with Super Agent, so check for a mod update.

## Uninstall

Leave Herdr running. Wait for pending replies, then right-click each enabled main agent and choose **Disable Super Agent**. This retires its open requests. Keeping the database does not reopen them.

Run `herdr-super-agent uninstall --dry-run`. Check which layout will be restored and which files will be removed or kept. The terminal shows a summary. For the full JSON list, redirect the preview to a new, private file.

If a session can’t be verified, check Herdr Core and resume the session if needed to disable it. If another layout still uses the mod, [review that layout](#manual-recovery) first.

**Keep your data:** Run `herdr-super-agent uninstall` and type `UNINSTALL` when the plan looks right. If a verified Super Agent layout is showing, the command switches back to its source. It removes verified installation files and the receipt, leaving history, drafts and attachments in place. Edited or shared files, layout backups and Herdr-generated files such as `gpui-kit.d.ts` can remain. Leave those files in place.

### Permanently delete inbox data

**This cannot be undone.** Choose this *instead of* normal uninstall, while the launcher is still installed. Back up anything you want to keep.

1. Run `herdr-super-agent uninstall --dry-run --purge`. Review the separate list of database files, revision file and referenced images.
2. Only if you want to delete the listed data, run `herdr-super-agent uninstall --purge` in an interactive terminal. Type `UNINSTALL`, then `PURGE` at the second prompt.

Purge stops if the database is busy, ownership is uncertain or attachments can’t be verified. Keep the data rather than forcing removal. A database that predates the receipt is not eligible for automatic deletion.

## Manual recovery

For installations without a receipt, or when an older layout blocks removal, **archive rather than delete**. Use a private backup folder outside Herdr’s app home. Keep the original paths with your backups.

1. Let replies finish and disable each enabled session. Check the physical app home and launcher as described [above](#files-and-locations). Inspect the exact layout JSON: confirm `content.mod` names this installation, `content.props.role` is `agents` and `cloned_from.name` identifies a working source that does not use the mod. Don’t infer ownership from a name or number.
2. Switch to that source in Herdr. Confirm `herdr-app status` shows it without errors. Move only the verified, now inactive Super Agent layout JSON to your backup folder. Leave the source and Herdr’s `layouts/.state/` files alone. Check other layouts for references before removing any mod files.
3. If you have a receipt, rerun `herdr-super-agent uninstall --dry-run`. If it’s clear, follow the [uninstall steps](#uninstall). Without a receipt, compare installed files with the original release and archive only verified files.
4. For any remaining launcher or skills, check the [exact destinations](#files-and-locations). Archive the launcher only if it points to this installation. Archive an individual `SKILL.md` only if it matches the same release’s `skill/SKILL.md` and isn’t shared. Leave skill directories, generated files, uncertain files and inbox data in place.

If the affected layout is still in use, the source is missing or the files don’t match, stop and [ask for help](../README.md#feedback) without posting private paths or inbox contents.

### Interrupted setup or removal

- **Setup or update:** Check that no setup is still running. Preserve the app home’s `.super-agent-setup/` folder if present. Compare `changes.json`, staged files and backups under `old/` with the installed paths before retrying. Don’t assume a file rollback restores the inbox.
- **Uninstall:** Check the reported `data/<mod>/.uninstall-…/restore.json`. Its first path corresponds to file `0`, the second to `1`, and so on. Restore remaining files only to verified, empty destinations. Never overwrite newer files.
