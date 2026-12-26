import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { titleFrom } from './index.ts'
import { nameFromFile, resolveLink, allNotes, saveNote, slugOf } from './store.ts'
import { folder } from './test-folder.ts'

// Which file a note's name gives it. These run on plain files, so on a Mac they meet a disk that doesn't tell capitals
// apart, and on Linux one that does.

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

describe('names in every script', () => {
  const NAMES = {
    'Список покупок': 'список-покупок.md',
    'Λίστα αγορών': 'λίστα-αγορών.md',
    '買い物リスト が': '買い物リスト-が.md',
    '장보기 목록': '장보기-목록.md',
    'قائمة التسوق': 'قائمة-التسوق.md',
    'רשימת קניות': 'רשימת-קניות.md',
    'हिन्दी सूची': 'हिन्दी-सूची.md',
    'รายการซื้อของ': 'รายการซื้อของ.md',
    'Crème brûlée': 'creme-brulee.md',
    'How to run the tests!': 'how-to-run-the-tests.md',
  }

  it('names a note’s file in its own letters, and finds it again', () => {
    const t = folder()
    for (const [name, file] of Object.entries(NAMES)) {
      expect(t.save({ name, body: name })).toMatchObject({ name, file: file.normalize('NFC') })
      expect(resolveLink(allNotes(t.host), name)?.name).toBe(name)
    }
    expect(Object.keys(t.all())).toHaveLength(Object.keys(NAMES).length)
  })

  it('keeps two names apart that share only their digits', () => {
    const t = folder()
    t.save({ name: '日本 2026', body: 'one' })
    t.save({ name: '中国 2026', body: 'two' })
    expect(Object.keys(t.all())).toEqual(['中国-2026.md', '日本-2026.md'])
  })

  it('leaves notes saved before in the files they have', () => {
    const before = { '2026.md': '---\nname: 日本 2026\n---\n\nold\n', 're-sume.md': '---\nname: Résumé\n---\n\nold\n' }
    const t = folder(before)
    for (const name of ['日本 2026', 'Résumé']) t.save({ name, description: '', body: 'typed\n' }, t.named(name))
    saveNote(t.host, 'main', { name: 'Résumé', body: 'by an agent\n' })
    expect(t.all()).toEqual({ '2026.md': '---\nname: 日本 2026\n---\n\ntyped\n', 're-sume.md': '---\nname: Résumé\n---\n\nby an agent\n' })
  })

  it('takes a title from the first line in any script, cut at a whole letter', () => {
    expect(titleFrom('# Список покупок\n\nмолоко')).toBe('Список покупок')
    expect(titleFrom('𠮷'.repeat(40))).toBe('𠮷'.repeat(30))
    expect(titleFrom(`a${'𠮷'.repeat(40)}`)).toBe(`a${'𠮷'.repeat(29)}`)
    expect(nameFromFile('q3.md', '# План на квартал')).toBe('План на квартал')
  })

  it('keeps file names short enough for the disk', () => {
    expect(Buffer.byteLength(slugOf('𠮷'.repeat(80)))).toBeLessThan(245)
    const t = folder()
    t.save({ name: '𠮷'.repeat(40), body: 'x' })
    expect(Object.keys(t.all())).toHaveLength(1)
  })
})
