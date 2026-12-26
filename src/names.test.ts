import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExtensionHost } from '@kothar/extension-api'
import { allNotes, bodyOf, saveNote, type Note } from './store.ts'

// Which file a note's name gives it. These run on plain files, so on a Mac they meet a disk that doesn't tell capitals
// apart, and on Linux one that does.

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** A notes folder and two spaces, App (a) and Other (b), with Home, and just enough of a host for the store. */
export function folder(files: Record<string, string> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notes-names-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  for (const [file, text] of Object.entries(files)) put(file, text)
  const chats = [{ id: 'a', name: 'App', keepsContext: true }, { id: 'b', name: 'Other', keepsContext: true }, { id: 'main', name: 'Home' }]
  const host = {
    storage: {
      dir,
      read: (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : undefined),
      write: put,
      remove: (f: string) => rmSync(join(dir, f), { force: true }),
    },
    chat: (id: string) => chats.find((c) => c.id === id),
    chats: () => chats,
    everyChatStorage: () => [],
  } as unknown as ExtensionHost
  const named = (name: string): Note => allNotes(host).find((n) => n.name === name)!
  const all = () => Object.fromEntries(readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.md')).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]))
  // As the popup saves: an open note's text, or a new name for it.
  const save = (input: Parameters<typeof saveNote>[2], replacing?: Note) => saveNote(host, 'a', { scope: replacing?.scope ?? 'space', ...input }, replacing, 'refuse', true)
  const rename = (note: Note, name: string) => save({ name, description: note.description, body: bodyOf(note) }, note)
  return { dir, host, named, all, save, rename }
}

describe('names that differ only in capitals', () => {
  it('renames a note to other capitals without losing it', () => {
    const t = folder({ 'Recipes.md': 'a long note\n' })
    const saved = t.rename(t.named('Recipes'), 'recipes')
    expect(saved).toMatchObject({ name: 'recipes', file: 'recipes.md' })
    expect(t.all()).toEqual({ 'recipes.md': 'a long note\n' })
    // And back, through a name line of its own.
    t.rename(t.named('recipes'), 'RECIPES')
    expect(Object.keys(t.all())).toEqual(['recipes.md'])
    expect(t.named('RECIPES')).toMatchObject({ file: 'recipes.md' })
  })

  it('never saves a new note over one whose file differs only in capitals', () => {
    const t = folder({ 'Groceries.md': 'a year of lists\n' })
    // For every space: taken beside a note of this space, which goes in a file of its own.
    t.save({ name: 'groceries', body: 'mine' })
    expect(t.all()).toEqual({ 'Groceries.md': 'a year of lists\n', 'groceries-2.md': expect.stringContaining('mine') })
    // In the same reach the name is taken.
    expect(() => t.save({ name: 'GROCERIES', body: 'x', scope: 'global' })).toThrow('already exists')
    const other = folder({ 'Groceries.md': 'a year of lists\n', 'untitled.md': 'groceries' })
    expect(() => other.rename(other.named('untitled'), 'groceries')).toThrow('already exists')
    expect(other.all()).toEqual({ 'Groceries.md': 'a year of lists\n', 'untitled.md': 'groceries' })
  })

  it('leaves the user’s own note alone when an agent saves one of that name for its space', () => {
    const t = folder({ 'Plan.md': 'the user’s plan\n' })
    saveNote(t.host, 'a', { name: 'Plan', body: 'agent text', scope: 'space' })
    expect(t.all()).toEqual({ 'Plan.md': 'the user’s plan\n', 'plan-2.md': expect.stringContaining('agent text') })
  })
  it('never saves over something in the folder that isn’t listed as a note', () => {
    const t = folder({ 'plan.md/inside.txt': 'a folder with a note’s name' })
    expect(t.save({ name: 'Plan', body: 'new' })).toMatchObject({ file: 'plan-2.md' })
  })

  it('puts a new note in the folder that’s there, however its capitals are given', () => {
    const t = folder({ 'Daily/2026-01-01.md': 'new year\n' })
    expect(t.save({ name: 'Standup', body: 'x', folder: 'daily' })).toMatchObject({ file: 'Daily/standup.md', folder: 'Daily' })
    expect(readdirSync(t.dir)).toEqual(['Daily'])
  })
})
