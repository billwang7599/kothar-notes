import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { saveNote } from './store.ts'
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
