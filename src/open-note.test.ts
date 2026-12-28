import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { missingFrom } from './index.ts'
import { asSent, buttonsIn, editorIn, rowsOf, startNotes, textsIn, until, viewsIn } from './test-popup.ts'

// What's typed, renamed or pasted in a note stays with that note, whichever one is open by the time it arrives.

async function twoNotes() {
  const t = await startNotes()
  t.global('Alpha.md', 'alpha text')
  t.global('Beta.md', 'beta text, precious')
  await t.panel()
  const alpha = await t.act('open', 'global:Alpha.md')
  const file = (name: string) => readFileSync(join(t.notesDir, name), 'utf8')
  // An action as the window sent it from a view drawn before.
  const from = (view: ExtensionView, name: string, value?: unknown) => t.panel({ action: asSent([view], { name, value }) })
  return { ...t, alpha, file, from }
}

// How many boxes the editor sits in, below the popup's main side.
const depthOf = (view: ExtensionView) => {
  const at = (node: ExtensionView, depth: number): number | undefined =>
    node.type === 'editor' ? depth : node.type === 'stack' ? node.children.map((child) => at(child, depth + 1)).find((d) => d !== undefined) : undefined
  return at(view.type === 'split' ? view.main : view, 0)
}

it('saves text sent after another note was opened to the note it was typed in', async () => {
  const { act, alpha, from, file } = await twoNotes()
  await act('open', 'global:Beta.md')
  await from(alpha, 'write', 'alpha text plus unsent typing')
  expect(file('Beta.md')).toBe('beta text, precious')
  expect(file('Alpha.md')).toBe('alpha text plus unsent typing')
})

it('draws each note’s editor in another spot, so the window closes the last one before showing the next', async () => {
  const { act, alpha } = await twoNotes()
  const beta = await act('open', 'global:Beta.md')
  const again = await act('open', 'global:Alpha.md')
  expect(new Set([depthOf(alpha), depthOf(beta), depthOf(again)]).size).toBe(3)
  // The same note opened again keeps its editor, and a third heading (an outline above it) doesn't move it.
  expect(depthOf(await act('open', 'global:Alpha.md'))).toBe(depthOf(again))
  const typed = await act('write', '# One\n\n# Two\n\n# Three\n')
  expect(viewsIn(typed).some((v) => v.type === 'card' && v.title === 'Outline')).toBe(true)
  expect(depthOf(typed)).toBe(depthOf(again))
  const spot = (view: ExtensionView) => view.type === 'split' && view.main.type === 'stack' && view.main.children.findIndex((child) => viewsIn(child).some((v) => v.type === 'editor'))
  expect(spot(typed)).toBe(spot(again))
})

it('follows a note renamed meanwhile, in Kothar or outside it', async () => {
  const { act, panel, alpha, from, file, notesDir } = await twoNotes()
  await act('open', 'global:Beta.md')
  await act('rename-row', { key: 'global:Alpha.md', text: 'Gamma' })
  await from(alpha, 'write', 'typed before the rename')
  expect(existsSync(join(notesDir, 'Alpha.md'))).toBe(false)
  expect(file('gamma.md')).toContain('typed before the rename')
  expect(file('Beta.md')).toBe('beta text, precious')

  const gamma = await act('open', 'global:gamma.md')
  renameSync(join(notesDir, 'gamma.md'), join(notesDir, 'Delta.md'))
  // Still open under its new file, and what's typed goes there.
  expect(editorIn(await panel())?.key).toBe('global:gamma.md')
  await from(gamma, 'write', 'typed after the move')
  expect(file('Delta.md')).toContain('typed after the move')
  expect(readdirSync(notesDir).filter((f) => f.endsWith('.md')).sort()).toEqual(['Beta.md', 'Delta.md'])
})

it('still draws a note whose file moves between two draws of the same moment', async () => {
  const { handle, chatId, views, notesDir } = await twoNotes()
  const draw = () => handle({ type: 'extension.panel.get', chatId, extension: 'notes', panel: 'notes' })
  const before = views().length
  draw()
  renameSync(join(notesDir, 'Alpha.md'), join(notesDir, 'Delta.md'))
  draw()
  await until(() => views().length >= before + 2)
  expect(views().slice(before).map((view) => view && editorIn(view)?.text)).toEqual(['alpha text', 'alpha text'])
})

it('keeps text typed in a note deleted meanwhile: with Undo after a delete here, as a note again after one elsewhere', async () => {
  const { act, alpha, from, file, notesDir } = await twoNotes()
  await act('delete', 'global:Alpha.md')
  await from(alpha, 'write', 'typed before the delete')
  expect(existsSync(join(notesDir, 'Alpha.md'))).toBe(false)
  await act('undo')
  expect(file('Alpha.md')).toBe('typed before the delete')

  const again = await act('open', 'global:Alpha.md')
  await act('open', 'global:Beta.md')
  rmSync(join(notesDir, 'Alpha.md'))
  const kept = await from(again, 'write', 'typed after it went')
  expect(file('alpha.md')).toContain('typed after it went')
  expect(file('Beta.md')).toBe('beta text, precious')
  expect(textsIn(kept)).toContain('“Alpha” was deleted while you typed. Your text is kept as “Alpha”.')
  // The next save of the same editor goes to the note it became.
  await from(again, 'write', 'typed after it went, and more')
  expect(readdirSync(notesDir).filter((f) => f.endsWith('.md')).sort()).toEqual(['Beta.md', 'alpha.md'])
  expect(file('alpha.md')).toContain('and more')
})

it('never puts text it can’t place in the open note', async () => {
  const { act, panel, file, notesDir } = await twoNotes()
  await act('open', 'global:Beta.md')
  await panel({ action: { name: 'write@before', value: 'From a window drawn before an update' } })
  expect(file('Beta.md')).toBe('beta text, precious')
  expect(file('from-a-window-drawn-before-an-update.md')).toContain('From a window drawn before an update')
  expect(readdirSync(notesDir).filter((f) => f.endsWith('.md'))).toHaveLength(3)
})

it('keeps a change made elsewhere as a note of its own when the note closes before the user picks a version', async () => {
  const { act, panel, from, file, notesDir } = await twoNotes()
  const typing = await act('write', 'alpha text, mine')
  writeFileSync(join(notesDir, 'Alpha.md'), 'alpha text, changed by an agent')
  // The window was shown the change, and asks which to keep; the user opens another note instead.
  await until(() => file('Alpha.md').includes('agent'))
  expect(editorIn(await panel())?.text).toBe('alpha text, changed by an agent')
  await act('open', 'global:Beta.md')
  await from(typing, 'write', 'alpha text, mine and more')
  expect(file('Beta.md')).toBe('beta text, precious')
  expect(file('Alpha.md')).toBe('alpha text, mine and more')
  expect(file('alpha-changed-outside.md')).toContain('alpha text, changed by an agent')
})

it('makes no copy when the user carries on from the change', async () => {
  const { act, panel, notesDir } = await twoNotes()
  writeFileSync(join(notesDir, 'Alpha.md'), 'alpha text, changed by an agent')
  await panel()
  await act('write', 'alpha text, changed by an agent, then by me')
  expect(readdirSync(notesDir).filter((f) => f.endsWith('.md')).sort()).toEqual(['Alpha.md', 'Beta.md'])
})

it('renames, describes, shares, links and pastes in the note it was done in', async () => {
  const { act, alpha, from, file, notesDir, global } = await twoNotes()
  global('Other.md', 'Alpha is named here')
  const mentioned = await act('open', 'global:Alpha.md')
  await act('open', 'global:Beta.md')
  await from(mentioned, 'link-mention', 'global:Other.md')
  expect(file('Other.md')).toBe('[[Alpha]] is named here')
  await from(alpha, 'picture', { path: 'attachments/a.png', mimeType: 'image/png', data: 'AA==' })
  await from(alpha, 'rename-open', 'Gamma')
  expect(file('gamma.md')).toContain('alpha text')
  expect(file('Beta.md')).toBe('beta text, precious')

  await act('describe')
  const form = await act('describe')
  await act('open', 'global:gamma.md')
  await from(form, 'described', { description: 'About beta' })
  expect(file('Beta.md')).toContain('description: About beta')
  expect(file('gamma.md')).not.toContain('About beta')
  const sharing = await act('sharing', 'global:gamma.md')
  await act('open', 'global:Beta.md')
  await from(sharing, 'share', 'all')
  expect(file('gamma.md')).toContain('spaces: [')
  expect(file('Beta.md')).not.toContain('spaces:')
  expect(existsSync(join(notesDir, 'attachments', 'a.png'))).toBe(true)
})

it('goes to the right note when two chats have the same one open and one of them renames it', async () => {
  const { act, handle, create, file, notesDir } = await twoNotes()
  await act('open', 'global:Alpha.md')
  const other = create('Elsewhere')
  const where = { chatId: other, extension: 'notes', panel: 'notes' } as const
  handle({ type: 'extension.panel.action', ...where, action: { name: 'open', value: 'global:Alpha.md' } })
  handle({ type: 'extension.panel.action', ...where, action: { name: 'rename-row', value: { key: 'global:Alpha.md', text: 'Gamma' } } })
  await until(() => existsSync(join(notesDir, 'gamma.md')))
  await act('write', 'typed in the first chat')
  expect(file('gamma.md')).toContain('typed in the first chat')
  expect(readdirSync(notesDir).filter((f) => f.endsWith('.md')).sort()).toEqual(['Beta.md', 'gamma.md'])
})

it('names a new note from its first line, even when that text arrives after another was opened', async () => {
  const { act, from, file } = await twoNotes()
  const made = await act('new', 'space')
  await act('open', 'global:Beta.md')
  await from(made, 'write', 'Groceries\n\nmilk')
  expect(file('groceries.md')).toContain('milk')
  const again = await act('new', 'space')
  await from(again, 'write', 'Список покупок\n\nмолоко')
  expect(file('список-покупок.md')).toContain('молоко')
  expect(buttonsIn(made).some((b) => b.label === 'New note')).toBe(true)
})

it('measures how much of a version a text lacks', () => {
  expect(missingFrom('alpha', 'alpha and more')).toBe(0)
  expect(missingFrom('alpha beta', 'alpha')).toBe(5)
  expect(missingFrom('aaa', 'aa')).toBe(1)
  expect(missingFrom('one two three', 'one three')).toBe(4)
})

it('gives the list no heading while notes are pinned, so a narrow popup’s Back doesn’t say Pinned', async () => {
  const { act } = await twoNotes()
  const view = await act('pin', 'global:Beta.md')
  const side = view.type === 'split' ? view.side : view
  // Kothar names Back after the side's first heading.
  expect(viewsIn(side).filter((v) => v.type === 'heading')).toEqual([])
  expect(viewsIn(side).find((v) => v.type === 'stack' && v.group === 'Pinned')).toBeDefined()
  expect(rowsOf(view, 'Pinned').map((r) => r.label)).toEqual(['Beta'])
})

it('shows “No notes yet” in a narrow popup too, until the first note and again after the last', async () => {
  const { act, panel } = await startNotes()
  // What a narrow popup shows: both sides without open, else the note (true) or the list (false).
  const narrow = (view: ExtensionView) => (view.type === 'split' ? view.open : view.type)
  const empty = (view: ExtensionView) => viewsIn(view).some((v) => v.type === 'empty' && v.title === 'No notes yet')
  const none = await panel({ opened: true })
  expect([narrow(none), empty(none)]).toEqual([undefined, true])

  const first = await act('new', 'space')
  expect([narrow(first), empty(first), !!editorIn(first)]).toEqual([true, false, true])
  // Opened again, and searching: the list, as before.
  expect(narrow(await panel({ opened: true }))).toBe(false)
  const nothing = await act('search', 'zzz')
  expect([narrow(nothing), empty(nothing)]).toEqual([false, false])
  const listed = await act('search', '')

  const gone = await act('delete', rowsOf(listed, 'Notes')[0]!.key)
  expect([narrow(gone), empty(gone)]).toEqual([undefined, true])
})
