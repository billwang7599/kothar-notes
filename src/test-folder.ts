import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach } from 'vitest'
import type { ExtensionHost } from '@kothar/extension-api'
import { allNotes, bodyOf, saveNote, type Note } from './store.ts'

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
