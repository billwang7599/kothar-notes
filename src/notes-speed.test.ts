import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { backlinksOf, filesIn, importFolder, leftOutOf, MAX_LISTED, mentionsOf, notesIn, parsedAt, resolveLink, textOf, type Note } from './index.ts'
import { folder } from './test-folder.ts'
import { buttonsIn, rowsOf, startNotes, textsIn } from './test-popup.ts'

const note = (name: string, file: string, scope: 'global' | 'space' = 'global'): Note => ({ key: `${scope}:${file}`, name, description: '', scope, spaces: scope === 'global' ? 'all' : ['s'], file, path: `/x/${file}` })

it('resolves a link to the same note as a scan would: a space note first, then the first in the list', () => {
  const notes = [note('Plan', 'plan.md'), note('Other', 'deploys/plan.md'), note('Plan', 'plan.md', 'space'), note('C++ tests', 'c-tests.md')]
  expect(resolveLink(notes, 'plan')?.key).toBe('space:plan.md')
  expect(resolveLink(notes, 'deploys/plan')?.key).toBe('global:deploys/plan.md')
  expect(resolveLink(notes, 'C tests')?.key).toBe('global:c-tests.md')
  expect(resolveLink(notes.slice(0, 2), 'plan')?.key).toBe('global:plan.md')
  expect(resolveLink(notes, 'nothing')).toBeUndefined()
})

it('finds backlinks among thousands of notes in well under a second', () => {
  const notes = Array.from({ length: 5000 }, (_, i) => note(`Note ${i}`, `note-${i}.md`))
  const bodies = new Map(notes.map((n, i) => [n.key, `[[Note ${(i * 7) % 5000}]] [[Note ${(i * 13) % 5000}]]`]))
  const started = performance.now()
  const linked = backlinksOf(notes, notes[7]!, (n) => bodies.get(n.key)!)
  expect(performance.now() - started).toBeLessThan(1000)
  expect(linked.length).toBeGreaterThan(0)
})

it('reads a note file again only when it changed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-notes-read-'))
  try {
    const path = join(dir, 'a.md')
    writeFileSync(path, 'one\n')
    const first = parsedAt(path, 'a.md')
    expect(parsedAt(path, 'a.md')).toBe(first)
    writeFileSync(path, 'two, longer\n')
    expect(parsedAt(path, 'a.md').body).toBe('two, longer\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('lists a folder’s own notes before a sub-folder that would fill the limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-notes-walk-'))
  try {
    mkdirSync(join(dir, 'a-big'))
    for (let i = 0; i < 5005; i++) writeFileSync(join(dir, 'a-big', `n${i}.md`), '')
    writeFileSync(join(dir, 'z-top.md'), '')
    const files = filesIn(dir)
    expect(files).toHaveLength(5000)
    expect(files[0]).toBe('z-top.md')
    expect(leftOutOf(dir)).toEqual({ over: 6, deep: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('draws the first notes of a long list with Show all, and every one on asking', async () => {
  const { space, panel, act } = await startNotes()
  for (let i = 0; i < MAX_LISTED + 5; i++) space(`n-${i}.md`, `# Note ${i}\n`)
  let view = await panel({ opened: true })
  expect(rowsOf(view, 'Notes')).toHaveLength(MAX_LISTED)
  const all = buttonsIn(view).find((b) => b.label === `Show all ${MAX_LISTED + 5}`)
  expect(all?.action).toEqual({ name: 'rows', value: true })
  view = await act('rows', true)
  expect(rowsOf(view, 'Notes')).toHaveLength(MAX_LISTED + 5)
  expect(buttonsIn(view).some((b) => b.label.startsWith('Show all'))).toBe(false)
  view = await panel({ opened: true })
  expect(rowsOf(view, 'Notes')).toHaveLength(MAX_LISTED)
})

it('reads the folder once for all an action asks, taking in what Notes saves, and again after it', async () => {
  const t = folder({ 'a.md': 'one [[B]] #x\n', 'b.md': '---\nname: B\n---\n\ntwo\n' })
  const dir = t.dir
  const [a] = notesIn(dir)
  expect(notesIn(dir)[0]).toBe(a)
  // What it saves is there at once, without reading the rest again.
  t.save({ name: 'C', body: 'names B' })
  expect(notesIn(dir).map((n) => n.file)).toEqual(['a.md', 'b.md', 'c.md'])
  expect(notesIn(dir)[0]).toBe(a)
  t.rename(t.named('B'), 'Bee')
  expect(notesIn(dir).map((n) => n.file).sort()).toEqual(['a.md', 'bee.md', 'c.md'])
  // Written elsewhere: seen the next time something is asked.
  await new Promise((resolve) => setImmediate(resolve))
  writeFileSync(join(dir, 'a.md'), 'changed\n')
  writeFileSync(join(dir, 'd.md'), 'new\n')
  expect(notesIn(dir).map((n) => n.file).sort()).toEqual(['a.md', 'bee.md', 'c.md', 'd.md'])
  expect(textOf(notesIn(dir).find((n) => n.file === 'a.md')!)).toBe('changed\n')
})

it('finds links and mentions the same as reading every note anew', () => {
  const t = folder({
    'plan.md': '---\nname: Plan\n---\n\nmine\n',
    'linked.md': 'see [[Plan]] and Plan\n',
    'named.md': 'the plan is good\n',
    'code.md': '`Plan` and `[[Plan]]`\n',
    'planet.md': 'planet\n',
  })
  const notes = notesIn(t.dir)
  const plan = notes.find((n) => n.name === 'Plan')!
  const read = (n: Note) => parsedAt(n.path, n.file).body
  expect(backlinksOf(notes, plan).map((n) => n.file)).toEqual(['linked.md'])
  expect(mentionsOf(notes, plan).map((n) => n.file)).toEqual(['named.md'])
  expect(backlinksOf(notes, plan, read)).toEqual(backlinksOf(notes, plan))
  expect(mentionsOf(notes, plan, read)).toEqual(mentionsOf(notes, plan))
})

const DEEP = '1/2/3/4/5/6/7/'

it('says under the list how many notes aren’t shown, and why', async () => {
  const { global, panel } = await startNotes()
  global('1/2/3/4/5/6/there.md', 'x')
  const said = (view: Parameters<typeof textsIn>[0]) => textsIn(view).find((text) => text.includes('shown'))
  expect(said(await panel({ opened: true }))).toBeUndefined()
  global(`${DEEP}one.md`, 'x')
  expect(said(await panel({ opened: true }))).toBe('1 note isn’t shown: it’s more than 6 folders deep. Show folder has every file.')
  global(`${DEEP}8/two.md`, 'x')
  expect(said(await panel({ opened: true }))).toBe('2 notes aren’t shown: they’re more than 6 folders deep. Show folder has every file.')
})

it('says how many notes an import left out, and imports the rest', async () => {
  const { garage, notesDir, act } = await startNotes()
  const from = join(garage, 'vault')
  mkdirSync(join(from, DEEP), { recursive: true })
  writeFileSync(join(from, DEEP, 'deep.md'), 'x')
  writeFileSync(join(from, DEEP, 'deep.png'), 'x')
  for (let i = 0; i < 5; i++) writeFileSync(join(from, `n${i}.md`), 'x')
  expect(textsIn(await act('import', from))).toContain('Imported 5 notes. 1 note wasn’t imported: it’s more than 6 folders deep')
  expect(filesIn(notesDir)).toHaveLength(5)
  for (let i = 0; i < 5000; i++) writeFileSync(join(from, `m${i}.md`), 'x')
  const result = importFolder(from, join(garage, 'elsewhere'))
  expect([result.notes, result.left]).toEqual([5000, { over: 5, deep: 1 }])
})
