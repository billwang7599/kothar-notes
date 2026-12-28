import { expect, it } from 'vitest'
import { bodyOf, noteText, parseNote, saveNote, setSpaces, unquoted } from './store.ts'
import { folder } from './test-folder.ts'

// Front matter written elsewhere (Obsidian, an editor) goes back as it came when a note is saved here.

const TRIP = '---\ndescription: |\n  Line one\n\n  Line two: with a colon\ntags: [x]\naliases:\n  - Voyage\n---\nbody\n'

it('keeps a description of several lines, word for word, until it’s changed', () => {
  const t = folder({ 'trip.md': TRIP })
  expect(t.named('trip').description).toBe('Line one Line two: with a colon')
  const type = (body: string) => t.save({ name: 'trip', description: t.named('trip').description, body }, t.named('trip'))
  type('typed\n')
  expect(t.all()['trip.md']).toBe(TRIP.replace('body\n', 'typed\n'))
  // Pinned, renamed and shared: still there.
  t.save({ name: 'trip', description: t.named('trip').description, body: 'typed\n', pinned: true }, t.named('trip'))
  setSpaces(t.named('trip'), ['a'])
  t.rename(t.named('trip'), 'Voyage')
  expect(t.all()['voyage.md']).toContain('description: |\n  Line one\n\n  Line two: with a colon\n')
  expect(t.all()['voyage.md']).toContain('aliases:\n  - Voyage\n')
  t.save({ name: 'Voyage', description: 'Short now', body: 'typed\n' }, t.named('Voyage'))
  expect(t.all()['voyage.md']).toContain('description: Short now\npinned: true')
  expect(t.all()['voyage.md']).not.toContain('Line one')
})

it('reads a name or description carried on below its key, in each of YAML’s ways', () => {
  const read = (yaml: string) => parseNote(`---\n${yaml}\n---\n\nx`, 'a.md')
  expect(read('description: >-\n  folded\n  text').description).toBe('folded text')
  expect(read('description: starts here\n  and goes on').description).toBe('starts here and goes on')
  expect(read('name: >\n  A long name\ndescription: d')).toMatchObject({ name: 'A long name', description: 'd', nameLines: ['name: >', '  A long name'] })
  // A comment is no part of it.
  expect(read('name: A\n# not: the name\n# nor this')).toEqual({ name: 'A', description: '', noDescription: true, body: 'x', extra: ['# not: the name', '# nor this'] })
  expect(read('description: a | b')).toEqual({ name: 'a', noName: true, description: 'a | b', body: 'x' })
})

it('gives back every line it doesn’t use, as it was', () => {
  for (const yaml of [
    '# a comment\ntitle: X',
    'pinned: 3\ncssclasses:\n- wide',
    'title: X\n\nother: |\n  one: two\n\n  three',
    'name: A\ndescription: \nlinks:\n  - "[[B]]"\nempty:',
  ]) {
    const parsed = parseNote(`---\n${yaml}\n---\n\nbody`, 'a.md')
    const { extra = [] } = parsed
    for (const line of yaml.split('\n')) if (!/^(name|description):/.test(line)) expect(extra, yaml).toContain(line)
    expect(noteText(parsed.name, parsed.description, parsed.body, true, parsed)).toBe(`---\n${yaml}\n---\n\nbody`)
  }
})

it('saves a note from elsewhere whose name or description is longer than one made here may be', () => {
  const long = 'Meeting notes '.repeat(8).trim()
  const t = folder({ [`${long}.md`]: `---\ndescription: ${'word '.repeat(60).trim()}\n---\nold\n`, '🎉.md': 'party\n' })
  const note = t.named(long)
  t.save({ name: note.name, description: note.description, body: 'typed\n' }, note)
  expect(bodyOf(t.named(long))).toBe('typed\n')
  t.save({ name: '🎉', description: '', body: 'party on\n' }, t.named('🎉'))
  expect(t.all()['🎉.md']).toBe('party on\n')
  // A new name still has to fit.
  expect(() => t.rename(t.named(long), `${long} and more`)).toThrow('at most 80')
  expect(() => saveNote(t.host, 'a', { name: 'New', description: 'word '.repeat(60), body: '' })).toThrow('at most 200')
})

it('reads a quoted name or description without its quotes, and keeps the file’s own until it’s changed', () => {
  const PLAN = '---\nname: "Plan"\ndescription: \'It\'\'s "the" plan: v2\'\ntags: ["x"]\n---\nbody\n'
  const t = folder({ 'plan.md': PLAN })
  const note = t.named('Plan')
  expect(note.description).toBe('It\'s "the" plan: v2')
  t.save({ name: note.name, description: note.description, body: 'typed\n' }, note)
  expect(t.all()['plan.md']).toBe(PLAN.replace('body\n', 'typed\n'))
  t.rename(t.named('Plan'), 'Roadmap')
  expect(t.all()['roadmap.md']).toContain('name: Roadmap\ndescription: \'It\'\'s "the" plan: v2\'\n')
  // Quotes inside, on one end, or never closed are the name's own.
  for (const own of ['Say "hi"', '"Hi" and "bye"', '"Hi', "Bill's", '"']) expect(unquoted(own)).toBe(own)
  expect(unquoted('"a \\"b\\" c"')).toBe('a "b" c')
  expect(unquoted('"\\x41"')).toBe('\\x41')
  // Empty quotes name nothing: the file does.
  expect(parseNote('---\nname: ""\n---\n\nx', 'My note.md').name).toBe('My note')
})

it('keeps quotes the user puts around a name', () => {
  const t = folder({})
  t.save({ name: '"Plan"', description: "'so called'", body: 'x\n' })
  expect(t.named('"Plan"').description).toBe("'so called'")
})
