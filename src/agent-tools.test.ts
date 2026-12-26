import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { editedBody } from './store.ts'
import { startNotes } from './test-popup.ts'

it('swaps a passage found once and appends on a new line', () => {
  expect(editedBody('# Log\n\n- one\n', { append: '- two' })).toBe('# Log\n\n- one\n- two\n')
  expect(editedBody('', { append: 'first\n\n' })).toBe('first\n')
  expect(editedBody('a [ ] b', { old: '[ ]', new: '[x]' })).toBe('a [x] b')
  expect(() => editedBody('a b a', { old: 'a', new: 'c' })).toThrow(/more than once/)
  expect(() => editedBody('a', { old: 'z', new: 'c' })).toThrow(/isn’t in the note/)
})

it('edit_note appends to a note and changes one passage, keeping its front matter and the rest byte for byte', async () => {
  const { space, tool, notesDir, chatId } = await startNotes()
  space('log.md', '---\nname: Log\ndescription: Work log\nowner: priya\n---\n\n# Log\n\n- [ ] ship   coupons\n')
  expect((await tool('edit_note', { name: 'log', append: '- Paired with Sam' })).isError).toBe(false)
  expect((await tool('edit_note', { name: 'Log', old: '- [ ] ship', new: '- [x] ship' })).isError).toBe(false)
  expect(readFileSync(join(notesDir, 'log.md'), 'utf8')).toBe(
    `---\nname: Log\ndescription: Work log\nspaces: [${chatId}]\nowner: priya\n---\n\n# Log\n\n- [x] ship   coupons\n- Paired with Sam\n`,
  )
  const missing = await tool('edit_note', { name: 'Log', old: 'nothing like this', new: 'x' })
  expect(missing).toMatchObject({ isError: true })
  expect(missing.text).toMatch(/isn’t in the note/)
  expect((await tool('edit_note', { name: 'Log' })).text).toMatch(/Give old and new, or append/)
  expect((await tool('edit_note', { name: 'Nope', append: 'x' })).text).toMatch(/No note named "Nope"/)
})

it('list_notes and search_notes give tags and filter by tag and folder', async () => {
  const { space, global, tool } = await startNotes()
  space('refunds.md', '# Refunds\n\nCoupons round down. #checkout/coupons\n')
  space('Daily/2026-11-28.md', '# 2026-11-28\n\nRefunds review. #checkout\n')
  global('supplier.md', '---\nname: Supplier\ntags: [suppliers]\n---\n\nRefunds via the portal.\n')
  const names = (text: string) => (JSON.parse(text) as { name: string }[]).map((n) => n.name).sort()
  const all = JSON.parse((await tool('list_notes')).text) as { name: string; tags: string[] }[]
  expect(all.find((n) => n.name === 'Supplier')?.tags).toEqual(['suppliers'])
  expect(names((await tool('list_notes', { tag: '#checkout' })).text)).toEqual(['2026-11-28', 'Refunds'])
  expect(names((await tool('list_notes', { folder: 'daily/' })).text)).toEqual(['2026-11-28'])
  expect(names((await tool('search_notes', { query: 'refunds tag:checkout' })).text)).toEqual(['2026-11-28', 'Refunds'])
  expect(names((await tool('search_notes', { query: 'path:daily' })).text)).toEqual(['2026-11-28'])
})

it('write_note makes a new note in the folder asked for, and leaves an existing one where it is', async () => {
  const { space, tool, notesDir } = await startNotes()
  space('plan.md', '# Plan\n')
  expect((await tool('write_note', { name: 'Standup', body: 'Notes', folder: 'Meetings' })).isError).toBe(false)
  expect(readFileSync(join(notesDir, 'Meetings', 'standup.md'), 'utf8')).toContain('Notes')
  expect((await tool('write_note', { name: 'Plan', body: 'New plan', folder: 'Elsewhere' })).isError).toBe(false)
  expect(readFileSync(join(notesDir, 'plan.md'), 'utf8')).toContain('New plan')
  expect((await tool('write_note', { name: 'X', body: 'x', folder: '../out' })).isError).toBe(true)
})

it('write_note keeps the description it isn’t given, and takes one that is', async () => {
  const { space, tool, notesDir } = await startNotes()
  space('style.md', '---\nname: Style\ndescription: >\n  How we\n  write\nowner: priya\n---\n\nOld\n')
  const text = () => readFileSync(join(notesDir, 'style.md'), 'utf8')
  await tool('write_note', { name: 'Style', body: 'New' })
  expect(text()).toContain('description: >\n  How we\n  write\n')
  expect(text()).toContain('New')
  await tool('write_note', { name: 'Style', body: 'Newer', description: 'Tone and words' })
  expect(text()).toContain('description: Tone and words\n')
  await tool('write_note', { name: 'Style', body: 'Newest', description: '' })
  expect(text()).toContain('description: \n')
})

it('write_note asks before it replaces a note every space has, or makes a second one of its name', async () => {
  const { global, tool, notesDir } = await startNotes()
  const read = (file: string) => readFileSync(join(notesDir, file), 'utf8')
  const files = () => readdirSync(notesDir).filter((file) => file.endsWith('.md')).sort()
  global('Style guide.md', '---\nname: Style\n---\n\nOld\n')
  const asked = await tool('write_note', { name: 'style', body: 'New' })
  expect(asked).toMatchObject({ isError: true })
  expect(asked.text).toContain('give scope "global" to replace it')
  expect(files()).toEqual(['Style guide.md'])
  expect(read('Style guide.md')).toContain('Old')
  // Replaced in its own file, whatever the capitals the name is given in.
  const replaced = JSON.parse((await tool('write_note', { name: 'style', body: 'New', scope: 'global' })).text)
  expect(replaced).toMatchObject({ replaced: true, saved: { scope: 'global' } })
  expect(files()).toEqual(['Style guide.md'])
  expect(read('Style guide.md')).toContain('New')
  const second = JSON.parse((await tool('write_note', { name: 'Style', body: 'Ours', scope: 'space' })).text)
  expect(second).toMatchObject({ replaced: false, saved: { scope: 'space' } })
  expect(second.alsoNamed).toContain('Style guide.md')
  // Now this space's own is the one meant.
  expect((await tool('write_note', { name: 'Style', body: 'Ours again' })).isError).toBe(false)
  expect(read('style.md')).toContain('Ours again')
  expect(read('Style guide.md')).toContain('New')
})

it('write_note refuses to guess between two notes of one name', async () => {
  const { global, tool, notesDir } = await startNotes()
  global('A/readme.md', 'one\n')
  global('B/readme.md', 'two\n')
  const answer = await tool('write_note', { name: 'readme', body: 'New', scope: 'global' })
  expect(answer).toMatchObject({ isError: true })
  expect(answer.text).toContain('A/readme.md, B/readme.md')
  expect(readFileSync(join(notesDir, 'A/readme.md'), 'utf8')).toBe('one\n')
})
