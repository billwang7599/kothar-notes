# Kothar Notes

The Notes extension for [Kothar](https://github.com/billwang7599/kothar), a desktop app for running coding agents.

- **Markdown notes** in a popup over the chat (⌘⇧N), as in Obsidian or Apple Notes, with search, pins, tags, `[[links]]`, daily notes, templates and a live-preview editor.
- **Sharing:** each note can be shown in every space, some of them, or none.
- **Agents use notes only through tools** when you ask; nothing goes into their prompts.
- **Import** a folder of Markdown notes.

## Installing it

In Kothar 0.6.0 or later, open Settings → Marketplace, turn on Community extensions, and install Notes.
It's a community extension: it uses only Kothar's public
[extension API](https://github.com/billwang7599/kothar/blob/main/packages/extension-api/index.ts), the same one
anyone's extension uses. `manifest.json` lists everything it does through that API (`uses`), and Kothar shows that
list before you turn it on.

Notes used to come with Kothar. An install from then is offered it once, with an Install button, and
everything it saved (its settings and its files in Kothar's folder) is picked up again as it was.

## Working on it

You need Node 26 or later.

```sh
npm install
npm run kothar      # fetches Kothar's source at the ref in .kothar-ref into ./kothar (or set KOTHAR_DIR)
npm run typecheck   # against Kothar's extension API
npm test            # on Kothar's own core and its fake engine; no real models
npm run build       # bundles src/ into main.mjs
npm run check       # checks main.mjs and manifest.json with Kothar's own checks
```

The tests start Kothar's core with this extension, as Kothar runs it. They never call a real model or engine.

To try a change in Kothar, build it, copy `manifest.json` and `main.mjs` into a Kothar checkout's `extensions/notes/`,
and restart `npm run dev` there. Kothar's own check (`npm run check:bundled` in Kothar) then reports that the files
aren't the pinned release, so the copy can't be committed by mistake.

## Releases

Bump `version` in `manifest.json`, then push a tag of the same version (`v1.2.0` for `1.2.0`). The release workflow
typechecks, tests, builds and checks, then publishes `manifest.json` and `main.mjs` as the release's assets, the
Marketplace's release format.

Kothar's app carries a pinned release of this extension. A new release reaches users when Kothar's pin moves to it, in
a Kothar update they choose to install. Kothar never checks GitHub for it in the background.

## License

MIT. Kothar itself is under its own license.
