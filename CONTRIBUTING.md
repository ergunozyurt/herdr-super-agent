# Contributing to Super Agent

When reporting a bug or opening a pull request, include your operating system and the versions reported by `herdr-app --version` and `hc --version`. For visible changes, include a screenshot without private agent names, projects or terminal content.

## Before opening a pull request

- Add tests in `test/`, outside the mod folder.
- Update [RECIPE.md](RECIPE.md) if the change affects how people use Super Agent.

If you changed the mod, check `git status --short --untracked-files=all` first. Stage only the files you intend to ship, including new files. The inventory uses Git’s list of tracked files but hashes their contents on disk. If every change under `mods/super-agent/` belongs in the release, run:

```bash
git add -- mods/super-agent/
npm run inventory
git add mods/super-agent/lib/inventory.json
```

From the repository root, run the fast tests, syntax checks and inventory check:

```bash
npm run check
```

Run the terminal tests inside Herdr and check the installed copy of your changes. The last command assumes the default install location.

```bash
npm run test:e2e
herdr-app check ~/.config/herdr-app/mods/super-agent
```

## After a Herdr update

Run `npm run follow-herdr`. It checks that Herdr’s `main` layout still uses `sheet-side` for Agents and compares the shipped `agents.js` with the version we last merged.

If the list changed, run `npm run follow-herdr -- --merge`. Resolve any conflicts, review [agent-list.js](mods/super-agent/agent-list.js) and test the installed mod in Herdr.

## Updating pi-tui

Super Agent ships a copy of pi-tui. If Dependabot has not already opened a pull request, change the version of `@earendil-works/pi-tui` in [package.json](package.json). Then run:

```bash
npm run vendor
npm run vendor:check
```

Review the vendor changes, then [stage them, rebuild the inventory and run the checks](#before-opening-a-pull-request). Test the updated editor in Herdr. CI runs `npm run vendor:check` and fails if the vendored files do not match the pinned version.

## Repository layout

- `mods/super-agent/` — the complete catalog mod and setup helper
- `mods/super-agent/vendor/` — vendored pi-tui and its dependencies, with `MANIFEST.json`
- `scripts/vendor.mjs` — refreshes or checks `vendor/`
- `scripts/inventory.mjs` — records the files shipped with the mod in `mods/super-agent/lib/inventory.json`
- `test/` — fast protocol/thread/store tests and isolated Herdr terminal tests
- `RECIPE.md` — the Herdr Mods catalog build brief
- `preview.png` — the catalog preview image
- `docs/images/` — README screenshots
- `mods/super-agent/NOTICE` — attribution for the Agents view derivative
