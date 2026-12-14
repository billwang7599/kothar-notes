import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, ChatEntry, EngineEvent } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { createNotesExtension } from './index.ts'

// Kothar with the changes line (host.changed and turn.changes). The Kothar this repo builds against may predate it.
const hasChangesLine = existsSync(join(import.meta.dirname, '..', 'kothar', 'packages', 'core', 'src', 'turn-changes.ts'))

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

it.skipIf(!hasChangesLine)('lists notes an agent wrote, edited and deleted on the turn’s changes line', async () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notes-changes-')))
  const tokens: string[] = []
  // A turn ends when it's stopped, as an engine's does.
  const engine: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start: (_machine, options, emit: (event: EngineEvent) => void) => {
      if (options.kotharMcp) tokens.push(options.kotharMcp.token)
      return { prompt: () => emit({ type: 'turn.started' }), interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }), respond() {}, close() {} }
    },
  }
  const kothar = await startCore({
    env: { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' },
    adapters: [engine],
    extensions: [createNotesExtension({ pollMs: 50 })],
    machine: sandboxingMachine,
  })
  cleanups.push(async () => {
    await kothar.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  const { core } = kothar
  core.handle({ type: 'chat.create', name: 'Shop' }, () => {})
  const chatId = core.chats().findLast((c) => c.name === 'Shop')!.id
  const entries = () => (core.chats().find((c) => c.id === chatId) as { entries?: ChatEntry[] } | undefined)?.entries ?? []
  const lines = () => entries().flatMap((e) => (e.type === ('turn.changes' as string) ? [(e as unknown as { items: unknown[] }).items] : []))
  const tool = async (name: string, args: object) => {
    const seen = lines().length
    core.handle({ type: 'chat.send', chatId, text: 'Go' }, () => {})
    await fetch(`http://127.0.0.1:${kothar.port}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.at(-1)}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    core.handle({ type: 'chat.interrupt', chatId }, () => {})
    await until(() => lines().length > seen, { what: 'the changes line' })
    return lines().at(-1)
  }
  const open = (file: string) => ({ name: 'open', value: `global:${file}` })
  expect(await tool('write_note', { name: 'Trip ideas', body: 'Lisbon' })).toEqual([
    { kind: 'note', label: 'Trip ideas', detail: 'new', extension: 'notes', panel: 'notes', action: open('trip-ideas.md') },
  ])
  expect(await tool('edit_note', { name: 'Trip ideas', append: 'Porto' })).toEqual([
    { kind: 'note', label: 'Trip ideas', detail: 'edited', extension: 'notes', panel: 'notes', action: open('trip-ideas.md') },
  ])
  expect(await tool('delete_note', { name: 'Trip ideas' })).toEqual([{ kind: 'note', label: 'Trip ideas', detail: 'deleted', extension: 'notes' }])
})
