import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ChatDetail, Extension, ExtensionAction, ExtensionHost, ExtensionListItem, ExtensionValues, ExtensionView } from '@kothar/extension-api'
import {
  allNotes,
  backlinksOf,
  bodyOf,
  DAILY_DIR,
  editedBody,
  dayName,
  fillTemplate,
  parseQuery,
  passesFilters,
  templatesIn,
  chainOf,
  find,
  freeFile,
  freeName,
  globalDir,
  hasSpaceNotes,
  frontMatterOf,
  fuzzyRanges,
  headingsIn,
  hitsIn,
  leftOutLine,
  leftOutOf,
  linkMention,
  mentionsOf,
  PASTED_PICTURE,
  importFolder,
  MAX_DESCRIPTION,
  MAX_NAME,
  type Note,
  type NoteScope,
  type NoteSort,
  spaceSlug,
  type NoteSpaces,
  migrateSpaceNotes,
  notesFor,
  noteToDelete,
  oneLine,
  relink,
  relinkEverywhere,
  rereadAll,
  removeNote,
  resolveLink,
  safeBody,
  sameFile,
  saveNote,
  searchNotes,
  setSpaces,
  signatureOf,
  snippetOf,
  SORTS,
  sortNotes,
  showsIn,
  spacesWithNotes,
  tagsOf,
  textOf,
  unshareSpace,
  wordCount,
  wordRanges,
} from './store.ts'
import { byDate, byName as byNameSort, orderOf, saveOrder, sortRows, sortView, type Order } from './list-sort.ts'

export * from './store.ts'

// Notes for the user, as in Obsidian or Apple Notes: Markdown files, each shared with every space, some or none. They
// open in a popup over the chat (⌘⇧N, or Notes in the sidebar) with a list and search on the left and a live-preview
// editor on the right. Agents get no notes in their prompts; they search, read and write them with the note tools when
// the user asks, reaching the notes shared with their space (Home: every note).
//
// Every note lives in the extension's own folder, <garage>/extensions/notes/: a plain folder of .md files (sub-folders
// too), so it can be opened as an Obsidian vault, and files edited there show up here. Which spaces a note shows in is
// a line in its front matter (store.ts).

// How many matching lines search_notes gives per note, and how many notes at most.
const MAX_HIT_NOTES = 20
// How many versions of a note's text count as known (shown in the editor or saved from it), to tell a change made
// outside Kothar from one the editor already has.
const KNOWN_VERSIONS = 8
const PREFS = '.prefs.json'
// The orders the popup's list can be in: by name or a date, Last changed by default. Tags and spaces narrow the list
// from the search box (#tag, in:space) instead. The values are the ones saved before, so an order picked then still
// applies; one saved that's gone (Tags, Spaces) reads as the default.
const NOTE_SORTS = [byNameSort('title', 'Name'), byDate('created', 'Created'), byDate('edited', 'Last changed')]
// A new note's name while it has none of its own; its first line names it as the user types.
const UNTITLED = 'Untitled'
// How much of a note's name goes into the name of a copy of it, so the rest fits MAX_NAME.
const MAX_KEPT_NAME = 50
const MAX_TITLE = 60
// The open note renamed in place from its heading: the new name.
const RENAME_OPEN = 'rename-open'
// Actions that work on the open note: once the user takes one, the note is no longer one the popup opened by itself.
const NOTE_ACTIONS = ['today', 'template', 'write', 'keep', 'jump', 'picture', 'link-mention', RENAME_OPEN, 'describe', 'cancel', 'described', 'pin', 'sharing', 'share', 'shared', 'context', 'reveal']
// Actions the editor sends by itself, such as a save as it closes, which aren't the user moving on.
const EDITOR_SENT = ['write', 'keep', 'picture']
// Actions that only change what the list shows, which leave the Undo line and the notice in place.
const LOOKING = ['search', 'tag', 'sort-notes', 'rows']
// A list row renamed in place: { key, text }.
const RENAME_ROW = 'rename-row'
// How many ways the editor can sit in the view, one per note opened in turn (see nested).
const EDITOR_PLACES = 8
// How many editors' notes are remembered, so a late save still finds its own.
const MAX_DOCS = 500
// How many notes a list section draws before a Show all button, so a big folder opens at once; search reaches the rest.
export const MAX_LISTED = 200
// A note with this many headings gets an outline to jump by.
const OUTLINE_MIN_HEADINGS = 3
// How many templates the list's Actions offer.
const MAX_TEMPLATES = 10
// The template a daily note starts from, when there's one with this name.
const DAILY_TEMPLATE = 'daily'
// A pasted picture's bytes, base64 (the editor sends at most 10 MB).
const MAX_PICTURE_BASE64 = Math.ceil((10 * 1024 * 1024 * 4) / 3) + 4

// Watches the note folders the popup has shown, so a note added, edited or deleted outside Kothar (in an editor, in
// Obsidian, by git, by an agent's own file tools) shows in an open popup without reopening it. owner is 'global' or a
// space id. It polls each folder's file names, sizes and times rather than using fs.watch, whose events don't arrive
// everywhere (they didn't under a sandboxed parent on macOS); a few stats every couple of seconds is cheap.
export function noteWatcher(onChange: (owner: string) => void, intervalMs = 2000) {
  const watched = new Map<string, { owner: string; seen: string }>()
  let timer: ReturnType<typeof setInterval> | undefined
  const check = () => {
    const owners = new Set<string>()
    for (const [dir, entry] of watched) {
      const now = signatureOf(dir)
      if (now === entry.seen) continue
      entry.seen = now
      owners.add(entry.owner)
    }
    for (const owner of owners) onChange(owner)
  }
  const stopIfIdle = () => {
    if (watched.size || !timer) return
    clearInterval(timer)
    timer = undefined
  }
  return {
    add(dir: string, owner: string) {
      if (watched.has(dir)) return
      watched.set(dir, { owner, seen: signatureOf(dir) })
      if (timer) return
      timer = setInterval(check, intervalMs)
      timer.unref?.()
    },
    // Takes in a change Kothar made itself, so it isn't reported back as one from outside.
    seen() {
      for (const [dir, entry] of watched) entry.seen = signatureOf(dir)
    },
    // Stops watching what belongs to the owner: a space that was deleted.
    forget(owner: string) {
      for (const [dir, entry] of watched) if (entry.owner === owner) watched.delete(dir)
      stopIfIdle()
    },
    closeAll() {
      watched.clear()
      stopIfIdle()
    },
  }
}

// What the popup shows per chat.
type PopupState = {
  // Not drawn yet: its first look opens the note last edited, as a notes app opens where you were.
  fresh?: boolean
  // The open note's key, and its editor's id (Doc): kept through a rename or move, so the editor (its cursor, its undo)
  // stays as it is.
  open?: string
  doc?: string
  // Where the editor sits in the view: another place for each note opened (see nested).
  place?: number
  query: string
  // The open note's description being edited, and why saving it failed.
  describing?: { error?: string }
  // Why renaming the open note in place failed, under its heading until the next action.
  renameError?: string
  // The last note deleted here, to bring back, and the notes still linking to it.
  deleted?: { name: string; scope: NoteScope; file: string; text: string; linkedFrom: string[] }
  // A line about the last thing done that's worth saying (an import, a conflict, an undo), with its tone.
  notice?: { text: string; tone: 'muted' | 'warning' | 'error' }
  importing?: boolean
  // The note was opened for the user (the popup's first look), so the editor doesn't take the keyboard.
  quiet?: boolean
  // A heading picked in the outline, for the editor to jump to: a new key per pick.
  jump?: { key: string; line: number }
  // Each list section draws every note, not just the first MAX_LISTED.
  allRows?: boolean
  // How many times the popup was opened from its launcher or keys, or the search was set from outside the box (a tag
  // clicked), so the box starts over at the query.
  opens?: number
  // The open note's "Shared with" list shows in place of its text, by the note's key.
  sharing?: string
}

// An editor the popup drew, and the note its text belongs to. What an editor sends names its Doc (write@<id>), so a save
// that arrives after another note was opened, or after its own was renamed, still goes to the note it was typed in.
type Doc = {
  note: Note
  // The editor's key in the view: the note's key as it opened, so its cursor is remembered per note.
  editor: string
  // The note was made here and is still named Untitled: its first line names it.
  auto?: boolean
  // The text the editor last had from Notes or sent to it, and the one before a change made outside that it was shown.
  shown?: string
  before?: string
}

// The editor, wrapped in as many plain stacks as its place says. Kothar's window reuses an editor drawn in the same spot,
// and it then sends what was typed in the last note as the next one's. In another spot, the last one closes first and
// sends its text as its own.
export const nested = (editor: ExtensionView, place: number): ExtensionView => (place ? { type: 'stack', gap: 'normal', children: [nested(editor, place - 1)] } : editor)

/** How much of a version isn't in the text: what's between the start and the end they share. */
export function missingFrom(version: string, text: string): number {
  const most = Math.min(version.length, text.length)
  let start = 0
  while (start < most && version[start] === text[start]) start++
  let end = 0
  while (end < most - start && version[version.length - 1 - end] === text[text.length - 1 - end]) end++
  return version.length - start - end
}

// Whether the text was typed over the version from before an outside change, not over the change itself: it keeps most
// of the one and lacks more of the other.
const typedOver = (before: string, outside: string, text: string) => {
  const lost = missingFrom(before, text)
  return lost * 2 <= before.length && missingFrom(outside, text) > lost
}

// The editor's width and size from Notes' settings; anything unknown reads as the default (Medium, Default).
const lineWidthOf = (values: ExtensionValues) => (values.lineWidth === 'narrow' || values.lineWidth === 'full' ? values.lineWidth : 'medium')
const textSizeOf = (values: ExtensionValues) => (values.textSize === 'small' || values.textSize === 'large' ? values.textSize : 'normal')

// The spaces a note is shared with that are still there and not archived, by name.
const liveSpacesOf = (host: ExtensionHost, note: Note) =>
  note.spaces === 'all'
    ? []
    : note.spaces
        .map((id) => host.chat(id))
        .filter((space): space is ChatDetail => hasSpaceNotes(space) && !space!.archived)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))

// Where a note shows, as its row says it: All spaces, the spaces' names ("Shop · Docs"), or Not shared.
export function whereLabel(host: ExtensionHost, note: Note): string {
  if (note.spaces === 'all') return 'All spaces'
  const names = liveSpacesOf(host, note).map((space) => space.name)
  return names.length ? names.join(' · ') : 'Not shared'
}

// Where a note shows, as the search's in: filter reads it: all, each live space's name as a slug, or none.
const whereKeys = (host: ExtensionHost, note: Note): string[] => {
  if (note.spaces === 'all') return ['all']
  const slugs = liveSpacesOf(host, note).map((space) => spaceSlug(space.name))
  return slugs.length ? slugs : ['none']
}

/**
 * Whether a note shows where every in: filter says: in:all, the notes shared with every space; in:none, those shared
 * with none still there; in:<space>, those that show in it (shared with it, or with every space).
 */
export function inSpaces(keys: string[], spaces: string[]): boolean {
  return spaces.every((space) => (space === 'all' || space === 'none' ? keys.includes(space) : keys.includes(space) || keys.includes('all')))
}

// Where a note shows, as the popup says it: All spaces, This space (the chat's own), the one space's name, Shared with
// N spaces, or Not shared (no space it's shared with is still there).
export function sharedLabel(host: ExtensionHost, note: Note, own?: string): string {
  if (note.spaces === 'all') return 'All spaces'
  const live = note.spaces.filter((id) => hasSpaceNotes(host.chat(id)))
  if (!live.length) return 'Not shared'
  if (live.length > 1) return `Shared with ${live.length} spaces`
  return live[0] === own ? 'This space' : (host.chat(live[0]!)?.name ?? 'Not shared')
}

const listedNote = (note: Note) => ({ name: note.name, description: note.description, scope: note.scope, path: note.path, tags: tagsOf(note) })

// The notes a list_notes or search_notes call asked for: with every tag given, and in the folder given.
const filteredBy = (notes: Note[], input: { tag?: unknown; folder?: unknown }, query = parseQuery('')) => {
  const tags = [...query.tags, ...(typeof input.tag === 'string' && input.tag.trim() ? [input.tag.trim().replace(/^#/, '').toLowerCase()] : [])]
  const folder = typeof input.folder === 'string' ? input.folder.trim().replace(/^\/+|\/+$/g, '').toLowerCase() : ''
  return notes.filter((note) => {
    const inFolder = !folder || (note.folder ?? '').toLowerCase() === folder || (note.folder ?? '').toLowerCase().startsWith(`${folder}/`)
    return inFolder && passesFilters(note, tagsOf(note), { ...query, tags })
  })
}

// Names in order, for thousands of them: one collator, not one per comparison.
const byLabel = new Intl.Collator().compare

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

// The Undo line's text: the note deleted, and up to two notes whose [[links]] to it now lead nowhere.
export function deletedLine(name: string, linkedFrom: string[]) {
  const quoted = linkedFrom.map((n) => `“${n}”`)
  if (!quoted.length) return `Deleted “${name}”`
  const who = quoted.length <= 2 ? quoted.join(' and ') : `${quoted.slice(0, 2).join(', ')} and ${quoted.length - 2} more`
  return `Deleted “${name}”. ${who} still ${quoted.length === 1 ? 'links' : 'link'} to it`
}

// A note's title from its first line, as Apple Notes and Bear name a note: its text without Markdown marks.
export function titleFrom(body: string): string {
  const first = body.split('\n').find((line) => line.trim()) ?? ''
  const plain = first
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]+/g, '')
    .replace(/[\\/:]/g, ' ')
  const line = oneLine(plain)
  if (line.length <= MAX_TITLE) return line
  const cut = line.slice(0, MAX_TITLE)
  // At a word's end, or, in a script written without spaces, at a whole letter.
  return (cut.lastIndexOf(' ') > 20 ? cut.slice(0, cut.lastIndexOf(' ')) : cut.replace(/[\uD800-\uDBFF]$/, '')).trim()
}

// An agent's note change, listed on the changes line under its reply (Kothar's host.changed): a new or edited note
// opens in the Notes popup; a deleted one just says so. Kothar before the changes line has no host.changed, so this
// does nothing there. (Typed here until the extension API that has it is the one this repo builds against.)
type ChangeReport = { kind: string; label: string; detail?: string; panel?: string; action?: { name: string; value?: unknown } }
function changedNote(host: ExtensionHost, chatId: string, note: Note, how: 'new' | 'edited' | 'deleted') {
  const changed = (host as ExtensionHost & { changed?: (chatId: string, change: ChangeReport) => void }).changed
  changed?.call(host, chatId, {
    kind: 'note',
    label: note.name,
    detail: how,
    ...(how !== 'deleted' && { panel: 'notes', action: { name: 'open', value: note.key } }),
  })
}

// pollMs: how often an open popup looks for notes changed outside Kothar (tests shorten it).
export function createNotesExtension({ pollMs = 2000, now = () => Date.now() }: { pollMs?: number; now?: () => number } = {}): Extension {
  const states = new Map<string, PopupState>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = { query: '', fresh: true }))
    return state
  }
  // Each note's texts the editor has had or sent, by path: a text on disk that isn't one of them was written outside
  // Kothar since the editor last looked.
  const known = new Map<string, string[]>()
  const know = (path: string, text: string) => {
    const list = (known.get(path) ?? []).filter((t) => t !== text)
    list.push(text)
    known.set(path, list.slice(-KNOWN_VERSIONS))
  }
  // Every editor drawn lately, by id. The ids differ between runs, so one from before a restart is never taken for a new one.
  const docs = new Map<string, Doc>()
  const run = Date.now().toString(36)
  let opened = 0
  const docOf = (state: PopupState) => (state.doc === undefined ? undefined : docs.get(state.doc))
  // A new editor for a note, as the one its popup shows.
  const newEditor = (state: PopupState, note: Note) => {
    const id = `${run}-${++opened}`
    docs.set(id, { note, editor: note.key })
    for (const old of [...docs.keys()].slice(0, Math.max(0, docs.size - MAX_DOCS))) docs.delete(old)
    state.doc = id
    state.place = ((state.place ?? 0) + 1) % EDITOR_PLACES
  }
  // The text the editor is shown. One that isn't what it had was written outside it.
  const show = (doc: Doc, text: string) => {
    if (doc.shown !== undefined && doc.shown !== text) doc.before ??= doc.shown
    doc.shown = text
  }
  const sent = (doc: Doc, text: string) => {
    doc.shown = text
    delete doc.before
  }
  // A note saved under another name or in another file: every editor and popup that has it goes along.
  const follow = (from: Note, to: Note) => {
    for (const doc of docs.values()) if (doc.note.key === from.key) doc.note = to
    if (from.key === to.key) return
    known.set(to.path, [...(known.get(from.path) ?? [])])
    for (const state of states.values()) {
      if (state.open === from.key) state.open = to.key
      if (state.sharing === from.key) state.sharing = to.key
    }
  }
  // An editor's note as it is now, or undefined when it's gone. One moved or renamed outside Kothar is still the same
  // file, with the text the editor was last shown.
  const noteIn = (notes: Note[], doc: Doc): Note | undefined => {
    const here = notes.find((note) => note.key === doc.note.key)
    if (here) return here
    const moved = doc.note.id === undefined ? undefined : notes.find((note) => note.id === doc.note.id && safeBody(note) === doc.shown)
    if (moved) follow(doc.note, moved)
    return moved
  }
  let hostOf: ExtensionHost | undefined
  // One folder holds every note: a change in it redraws every chat's popup.
  const watcher = noteWatcher((owner) => {
    const host = hostOf
    if (!host) return
    if (owner === 'global') return host.refresh()
    for (const chat of host.chats()) {
      if (chainOf(host, chat.id)[0]?.id !== owner) continue
      try {
        host.refresh(chat.id)
      } catch {
        // Removed meanwhile.
      }
    }
  }, pollMs)
  // One folder holds every note, so one watch covers them all.
  const watchFor = (host: ExtensionHost) => {
    hostOf = host
    watcher.add(globalDir(host), 'global')
  }

  // The order picked before the sort control, in the ⋯ menu: edited or created newest first, or title A to Z.
  const sortOf = (host: ExtensionHost): NoteSort => {
    try {
      const sort = JSON.parse(host.storage.read(PREFS) ?? '{}').sort
      return SORTS.includes(sort) ? sort : 'edited'
    } catch {
      return 'edited'
    }
  }

  const noteOrder = (host: ExtensionHost): Order => {
    const before = sortOf(host)
    return orderOf(host, 'notes', NOTE_SORTS, { by: before, direction: before === 'title' ? 'asc' : 'desc' })
  }
  // Notes in the order picked, by name where it ties.
  const ordered = (notes: Note[], order: Order) =>
    sortRows(sortNotes(notes, 'title'), order, { edited: (n) => n.edited || undefined, created: (n) => n.created || undefined, title: (n) => n.name })

  // Each note's text, tags and where it shows, read once per draw, and the notes a search matches: its words in a
  // note's name, text, tags or spaces' names, then its #tag and in:space filters, best matches first.
  const lookup = (host: ExtensionHost, notes: Note[]) => {
    const bodies = new Map(notes.map((note) => [note.key, textOf(note)]))
    const tagged = new Map(notes.map((note) => [note.key, tagsOf(note)]))
    // Notes shared with the same spaces show in the same places: looked up once.
    const places = new Map<string, { keys: string[]; names: string }>()
    const placeOf = (note: Note) => {
      const key = String(note.spaces)
      let place = places.get(key)
      if (!place) {
        place = { keys: whereKeys(host, note), names: note.spaces === 'all' ? 'All spaces' : liveSpacesOf(host, note).map((space) => space.name).join('\n') }
        places.set(key, place)
      }
      return place
    }
    const where = new Map(notes.map((note) => [note.key, placeOf(note).keys]))
    const matching = (query: string) => {
      const parsed = parseQuery(query)
      const searchable = (note: Note) => [bodies.get(note.key)!, ...tagged.get(note.key)!.map((tag) => `#${tag}`), placeOf(note).names].join('\n')
      const matched = searchNotes(notes, parsed.text, searchable, true).filter(
        (note) => passesFilters(note, tagged.get(note.key)!, parsed) && inSpaces(where.get(note.key)!, parsed.spaces),
      )
      return { parsed, matched }
    }
    return { bodies, tagged, where, matching }
  }

  // What typing # or in: in the search offers: every tag, most used first, and every place a note shows (All spaces,
  // each space a note is shared with, by name, Not shared), each with how many notes it'd leave.
  const suggestions = (host: ExtensionHost, notes: Note[], tagged: Map<string, string[]>, where: Map<string, string[]>) => {
    const tagCounts = new Map<string, number>()
    for (const tags of tagged.values()) for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
    const spaces = spacesOf(host)
      .map((space) => ({ value: spaceSlug(space.name), label: space.name }))
      .filter((space, i, all) => all.findIndex((s) => s.value === space.value) === i)
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }))
    // A space shows once a note is shared with it by name; its count takes in the notes for every space too.
    const named = new Set([...where.values()].flat())
    const count = (slug: string) => (slug === 'all' || slug === 'none' || named.has(slug) ? notes.filter((note) => inSpaces(where.get(note.key)!, [slug])).length : 0)
    return [
      {
        prefix: '#',
        options: [...tagCounts]
          .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
          .map(([tag, n]) => ({ value: tag, count: n })),
      },
      {
        prefix: 'in:',
        options: [
          { value: 'all', label: 'All spaces', count: count('all') },
          ...spaces.map((space) => ({ ...space, count: count(space.value) })),
          { value: 'none', label: 'Not shared', count: count('none') },
        ].filter((option) => option.count),
      },
    ]
  }

  // The spaces a note can be shared with.
  const spacesOf = (host: ExtensionHost) => spacesWithNotes(host).filter((space) => !space.archived)

  // The chat's own space, when it keeps notes (Home and a chat of an extension's own keep none).
  const ownOf = (host: ExtensionHost, chat: ChatDetail) => {
    const own = chainOf(host, chat.id)[0]
    return hasSpaceNotes(own) ? own : undefined
  }

  // The notes a note's [[links]], backlinks and mentions are read among: the ones the chat reaches when the note is one
  // of them, else the ones the note's first space reaches (or every note), as where the note shows would see them.
  const reachOf = (host: ExtensionHost, chat: ChatDetail, note: Note | undefined): Note[] => {
    const here = notesFor(host, chat.id)
    if (!note || here.some((n) => n.key === note.key)) return here
    const space = liveSpacesOf(host, note)[0]
    return space ? notesFor(host, space.id) : allNotes(host)
  }

  // query: what a search typed, to highlight in the name, and in snippet (the line of text it matched), shown under it.
  const row = (host: ExtensionHost, note: Note, open: string | undefined, sort: NoteSort, snippet?: string, query = ''): ExtensionListItem => {
    const time = sort === 'created' ? note.created : note.edited
    // Just a short time on the row; the folder a note sits in shows on hover, with its description.
    const detail = sort !== 'title' && time ? host.time.ago(time, now()) : undefined
    const hint = [note.description, note.folder && `In ${note.folder}`].filter(Boolean).join('\n')
    const words = wordRanges(note.name, query)
    // A name that holds the words gets them marked; one found by its letters in order, those letters.
    const marks = query.trim() ? (words.length ? words : fuzzyRanges(note.name, query)) : []
    return {
      key: note.key,
      label: note.name,
      selected: note.key === open,
      action: { name: 'open', value: note.key },
      ...(detail && { detail }),
      ...(hint && { hint }),
      ...(marks.length && { marks }),
      ...(snippet && { excerpt: { text: snippet, marks: wordRanges(snippet, query) } }),
    }
  }

  // The popup's left side: New note and Today, the search and the order, then every note: pinned ones on top, then the
  // rest in the order picked. The search narrows by words, #tag and in:space.
  const side = (chat: ChatDetail, host: ExtensionHost, notes: Note[], state: PopupState): ExtensionView => {
    const own = ownOf(host, chat)
    const spaceNotes = !!own
    const order = noteOrder(host)
    const sort = order.by as NoteSort
    const { bodies, tagged, where, matching } = lookup(host, notes)
    const { parsed, matched } = matching(state.query)
    const searching = !!parsed.text
    // While searching, best matches first; otherwise the order picked.
    const shown = searching ? matched : ordered(matched, order)
    // The line of text a search matched, for a note whose name doesn't hold every word.
    const snippet = (note: Note) => {
      if (!searching) return undefined
      const words = parsed.text.toLowerCase().split(/\s+/).filter(Boolean)
      if (words.every((w) => note.name.toLowerCase().includes(w))) return undefined
      return snippetOf(bodies.get(note.key)!, parsed.text)
    }
    const filtered = searching || !!parsed.tags.length || !!parsed.paths.length || !!parsed.spaces.length
    const pinned = filtered ? [] : shown.filter((note) => note.pinned)
    const rest = shown.filter((note) => !pinned.includes(note))
    // Each row says where its note shows, then (in a date order) when it was changed or made; the name always wins room.
    // Each note in the list renames in place (double-click, F2, or Rename on right-click), as a space does.
    const rowOf = (note: Note) => {
      const item = row(host, note, state.open, sort, snippet(note), parsed.text)
      return { ...item, detail: [whereLabel(host, note), item.detail].filter(Boolean).join(' · '), rename: { value: note.name } }
    }
    // At most MAX_LISTED rows until Show all; search reaches the rest.
    const drawn = state.allRows ? rest : rest.slice(0, MAX_LISTED)
    const cut = rest.length - drawn.length
    const listing: ExtensionView = { type: 'list', label: 'Notes', items: drawn.map(rowOf), rename: RENAME_ROW, ...(filtered && { empty: 'Nothing matches' }) }
    const showAll: ExtensionView[] = cut
      ? [
          {
            type: 'row',
            children: [{ type: 'button', label: `Show all ${rest.length.toLocaleString('en-US')}`, variant: 'ghost', action: { name: 'rows', value: true }, hint: 'Or search to find one' }],
          },
        ]
      : []
    const leftOut = leftOutLine(leftOutOf(globalDir(host)), 'shown')
    const query = oneLine(state.query)
    // Typing a name no note has offers to make it, as a quick switcher does; a search with filters only finds.
    const offerNew =
      query && query === oneLine(parsed.text) && query.length <= MAX_NAME && !notes.some((note) => note.name.toLowerCase() === query.toLowerCase())
    // Templates from the notes this chat reaches.
    const templates = templatesIn(notesFor(host, chat.id))
    const scopeFor: NoteScope = spaceNotes ? 'space' : 'global'
    const into = spaceNotes ? 'this space' : 'all spaces'
    // The list's rarer actions, in its Actions list (⌘K) until asked for.
    const more: ExtensionView = {
      type: 'actions',
      label: 'Note actions',
      items: [
        ...(spaceNotes ? [{ label: 'New note for all spaces', action: { name: 'new', value: 'global' } }, { type: 'divider' as const }] : []),
        ...templates.slice(0, MAX_TEMPLATES).map((t) => ({
          label: `New from “${t.name}”`,
          action: { name: 'template', value: t.key },
          hint: `From ${t.folder}/`,
        })),
        ...(templates.length ? [{ type: 'divider' as const }] : []),
        {
          label: 'Import folder…',
          action: { name: 'import' },
          pick: { kind: 'folder' as const, title: `Import a folder of Markdown notes into ${into}` },
          hint: 'An Obsidian vault or a Bear export',
        },
        { label: 'Import from path…', action: { name: 'importing' } },
        { label: 'Show folder', action: { name: 'folder' } },
      ],
    }
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        {
          type: 'row',
          justify: 'between',
          children: [
            {
              type: 'row',
              children: [
                {
                  type: 'button',
                  label: 'New note',
                  variant: offerNew ? 'normal' : 'primary',
                  action: { name: 'new', value: scopeFor },
                  hint: spaceNotes ? 'In this space' : 'For every space',
                },
                { type: 'button', label: 'Today', variant: 'ghost', action: { name: 'today' }, hint: `Today’s note, in ${DAILY_DIR}/ in ${into}` },
              ],
            },
            more,
          ],
        },
        {
          type: 'row',
          children: [
            {
              type: 'search',
              key: `${chat.id}:${state.opens ?? 0}`,
              value: state.query,
              placeholder: 'Search, #tag, in:space',
              action: 'search',
              submit: 'go',
              // Opening the popup goes to the search box, unless a note was opened for typing (a link, a new note).
              autofocus: !state.open || !!state.quiet,
              suggest: suggestions(host, notes, tagged, where),
            },
            // While searching, the best matches lead, so there's no order to pick.
            ...(searching ? [] : [sortView(NOTE_SORTS, order, 'sort-notes')]),
          ],
        },
        ...importForm(state, into),
        ...(offerNew
          ? [
              {
                type: 'button' as const,
                label: `New note “${query}”`,
                variant: 'primary' as const,
                action: { name: 'create', value: { name: query, scope: scopeFor } },
              },
            ]
          : []),
        ...(state.deleted
          ? [
              {
                type: 'row' as const,
                justify: 'between' as const,
                children: [
                  { type: 'text' as const, text: deletedLine(state.deleted.name, state.deleted.linkedFrom), tone: 'muted' as const, small: true },
                  { type: 'button' as const, label: 'Undo', variant: 'ghost' as const, action: { name: 'undo' }, hint: `Brings “${state.deleted.name}” back` },
                ],
              },
            ]
          : []),
        ...(state.notice ? [{ type: 'text' as const, text: state.notice.text, tone: state.notice.tone, small: true }] : []),
        ...(pinned.length
          ? [
              // A named group, not a heading: Kothar names a narrow popup's Back button after the list's first heading.
              { type: 'stack' as const, group: 'Pinned', children: [{ type: 'list' as const, label: 'Pinned', items: pinned.map((note) => rowOf(note)), rename: RENAME_ROW }] },
            ]
          : []),
        listing,
        ...showAll,
        ...(leftOut ? [{ type: 'text' as const, text: `${leftOut}. Show folder has every file.`, tone: 'muted' as const, small: true }] : []),
      ],
    }
  }

  // Import from a typed path (Actions → Import from path…); the menu's Import folder… uses the system's picker,
  // which only the desktop app has.
  const importForm = (state: PopupState, into: string): ExtensionView[] =>
    state.importing
      ? [
          {
            type: 'form',
            key: 'import',
            fields: [{ name: 'path', label: `Folder to import into ${into}`, placeholder: '~/Notes', mono: true }],
            submit: { label: 'Import', action: 'import' },
            cancel: { label: 'Cancel', action: { name: 'cancel-import' } },
          },
        ]
      : []

  // Whether the note is one of the space's context files already, or undefined where there's no context to add it to
  // (Home keeps no files).
  const inContext = (host: ExtensionHost, chat: ChatDetail, note: Note) => {
    const space = chainOf(host, chat.id)[0]
    if (!hasSpaceNotes(space)) return undefined
    const real = (path: string) => {
      try {
        return realpathSync(path)
      } catch {
        return path
      }
    }
    return space!.files.map(real).includes(real(note.path))
  }

  // The open note's spaces, each with a switch, in place of its text: All spaces (new ones too), then every space, this
  // one marked. Home isn't one: it sees every note. It stays open across switches until Done.
  // Its buttons are a form's, with no fields: Kothar gives a form Esc anywhere in the stack that holds it, so Esc closes
  // this list and not all of Notes. Drawn in the header's own stack, so the button that opened it counts too.
  const sharingList = (host: ExtensionHost, note: Note, ownId: string | undefined, share: string): ExtensionView[] => {
    const all = note.spaces === 'all'
    return [
      { type: 'heading', text: 'Shared with' },
      { type: 'text', text: 'Agents in these spaces can read it. Home sees every note.', tone: 'muted', small: true },
      {
        type: 'list',
        label: 'Shared with',
        grouped: true,
        items: [
          {
            key: 'all',
            label: 'All spaces',
            description: 'New spaces too',
            button: { label: 'All spaces', switch: true, pressed: all, action: { name: share, value: 'all' } },
          },
          ...spacesOf(host).map((space) => ({
            key: space.id,
            label: space.name,
            ...(space.id === ownId && { badges: [{ text: 'This space', tone: 'muted' as const }] }),
            button: { label: space.name, switch: true, pressed: all || (note.spaces as string[]).includes(space.id), action: { name: share, value: space.id } },
          })),
        ],
      },
      { type: 'form', key: `sharing:${note.key}`, fields: [], submit: { label: 'Done', action: 'shared' }, cancel: { label: 'Back to note', action: { name: 'shared' } } },
    ]
  }

  const main = (host: ExtensionHost, chat: ChatDetail, note: Note | undefined, state: PopupState, notes: Note[], values: ExtensionValues): ExtensionView => {
    if (!note) {
      // The popup's one empty state. New note is beside it, over the list.
      if (notes.length) return { type: 'empty', title: 'Pick a note', text: 'Or make a new one with New note.' }
      return { type: 'empty', title: 'No notes yet', text: 'Press New note to write your first, or import a folder of Markdown notes from Actions.' }
    }
    const context = inContext(host, chat, note)
    const own = chainOf(host, chat.id)[0]
    const ownId = hasSpaceNotes(own) ? own!.id : undefined
    const shared = sharedLabel(host, note, ownId)
    const body = textOf(note)
    know(note.path, body)
    const doc = docOf(state)!
    doc.note = note
    show(doc, body)
    // An action on this note, whichever one is open when it arrives.
    const on = (name: string) => `${name}@${state.doc}`
    const words = wordCount(body)
    const edited = note.edited ? `Edited ${host.time.agoSentence(note.edited, now())}` : ''
    const meta = [edited, `${words} ${words === 1 ? 'word' : 'words'}`].filter(Boolean).join(' · ')
    // Only the name and one ⋯ menu stay in view; where the note is kept, when it was edited and how long it is show on
    // hovering the name.
    const about = [
      note.description,
      [note.folder, note.pinned && 'Pinned'].filter(Boolean).join(' · '),
      meta,
    ]
      .filter(Boolean)
      .join('\n')
    const header: ExtensionView = {
      type: 'row',
      justify: 'between',
      children: [
        // Renamed in place: F2 or a double-click on it, or Rename in its ⋯.
        { type: 'heading', text: note.name, rename: on(RENAME_OPEN), ...(about && { hint: about }) },
        {
          type: 'row',
          children: [
            // Where the note shows; it opens the list of spaces to share it with.
            { type: 'button', label: shared, variant: 'ghost', action: { name: 'sharing', value: note.key } },
            {
              type: 'menu',
              label: `More for ${note.name}`,
              items: [
                ...(context === undefined
                  ? []
                  : [
                      {
                        label: context ? 'In context' : 'Add to context',
                        disabled: context,
                        action: { name: 'context', value: note.key },
                        hint: 'Its agents get it in full',
                      },
                    ]),
                { label: note.pinned ? 'Unpin' : 'Pin', action: { name: 'pin', value: note.key } },
                { label: 'Rename', rename: on(RENAME_OPEN) },
                { label: note.description ? 'Edit description…' : 'Add description…', action: { name: 'describe' } },
                { label: 'Show in Finder', action: { name: 'reveal', value: note.key }, hint: note.path },
                { type: 'divider' as const },
                { label: 'Delete', action: { name: 'delete', value: note.key }, danger: true },
              ],
            },
          ],
        },
      ],
    }
    if (state.sharing === note.key) return { type: 'stack', gap: 'normal', children: [{ type: 'stack', gap: 'normal', children: [header, ...sharingList(host, note, ownId, on('share'))] }] }
    // The name renames in place on the heading; the one-line description, shown on hovering it, is edited here.
    const describe: ExtensionView[] = [
      ...(state.renameError ? [{ type: 'text' as const, text: state.renameError, tone: 'error' as const }] : []),
      ...(state.describing
        ? [
            ...(state.describing.error ? [{ type: 'text' as const, text: state.describing.error, tone: 'error' as const }] : []),
            {
              type: 'form' as const,
              key: `describe:${note.key}`,
              fields: [{ name: 'description', label: 'Description', value: note.description, placeholder: 'One line, optional' }],
              submit: { label: 'Save', action: on('described') },
              cancel: { label: 'Cancel', action: { name: 'cancel' } },
            },
          ]
        : []),
    ]
    const reach = reachOf(host, chat, note)
    const backlinks = backlinksOf(reach, note)
    const mentions = mentionsOf(reach, note)
    const headings = headingsIn(body)
    const outline: ExtensionView[] =
      headings.length >= OUTLINE_MIN_HEADINGS
        ? [
            {
              type: 'card',
              title: 'Outline',
              // Folded, so the note's text comes first; one click shows its headings.
              open: false,
              children: [
                {
                  type: 'list',
                  label: 'Outline',
                  items: headings.map((h, i) => ({
                    key: `${i}:${h.line}`,
                    // Deeper headings sit further in.
                    label: `${'\u2003'.repeat(Math.max(0, h.level - headings.reduce((min, x) => Math.min(min, x.level), 6)))}${h.text}`,
                    action: { name: 'jump', value: h.line },
                  })),
                },
              ],
            },
          ]
        : []
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        // In one stack, so a card that shows while the user types doesn't move the editor, which would start it over.
        { type: 'stack', gap: 'normal', children: [header, ...describe, ...outline] },
        nested({
          type: 'editor',
          key: doc.editor,
          text: body,
          change: on('write'),
          links: on('link'),
          tags: 'tag',
          label: note.name,
          placeholder: 'Start typing. The first line names the note. [[Another note]] links, #tag tags',
          autofocus: !state.describing && !state.quiet,
          completions: [...new Set(reach.filter((n) => n.key !== note.key).map((n) => n.name))].sort(byLabel),
          keep: on('keep'),
          // Pictures sit beside the note, in attachments/; pasted ones are saved there.
          files: dirname(note.path),
          paste: on('picture'),
          width: lineWidthOf(values),
          size: textSizeOf(values),
          ...(state.jump && { jump: state.jump }),
        }, state.place ?? 0),
        // Links to the note, folded under the text so it comes first, and only when there are any.
        ...(backlinks.length
          ? [
              {
                type: 'card' as const,
                title: 'Linked from',
                open: false,
                badges: [{ text: String(backlinks.length), tone: 'muted' as const, hint: 'Notes with a [[link]] to this one' }],
                children: [{ type: 'list' as const, label: 'Linked from', items: backlinks.map((n) => row(host, n, undefined, 'title')) }],
              },
            ]
          : []),
        ...(mentions.length
          ? [
              {
                type: 'card' as const,
                title: 'Mentioned in',
                open: false,
                badges: [{ text: String(mentions.length), tone: 'muted' as const, hint: `Notes that name “${note.name}” without a [[link]]` }],
                children: [
                  {
                    type: 'list' as const,
                    label: 'Mentioned in',
                    items: mentions.map((n) => ({
                      ...row(host, n, undefined, 'title', snippetOf(textOf(n), note.name), note.name),
                      button: { label: 'Link', action: { name: on('link-mention'), value: n.key }, hint: `Make its first mention a [[link]] to “${note.name}”` },
                    })),
                  },
                ],
              },
            ]
          : []),
      ],
    }
  }

  // Keeps a version of the note that's about to be replaced (changed outside Kothar while the user typed) as a note of
  // its own beside it, "<name> (changed outside)", so neither is lost, and says so.
  const keepCopy = (chatId: string, host: ExtensionHost, notes: Note[], note: Note, body: string, state: PopupState) => {
    const copy = saveNote(
      host,
      chatId,
      { name: freeName(notes, note.scope, `${note.name.slice(0, MAX_KEPT_NAME)} (changed outside)`), description: note.description.slice(0, MAX_DESCRIPTION), body, scope: note.scope, spaces: note.spaces },
      undefined,
      'refuse',
      true,
    )
    state.notice = { text: `“${note.name}” changed outside Kothar while you typed. That version is kept as “${copy.name}”.`, tone: 'warning' }
  }

  // Text typed in a note that's gone. One the user just deleted takes it along, for Undo; one deleted elsewhere is saved
  // again, so nothing typed is lost.
  const saveOrphan = (chatId: string, host: ExtensionHost, notes: Note[], doc: Doc | undefined, text: string, state: PopupState) => {
    if (!text.trim()) return
    const gone = doc?.note
    const undo = gone && [...states.values()].find((s) => s.deleted?.file === gone.file)?.deleted
    if (undo) {
      undo.text = frontMatterOf(undo.text) + text
      return
    }
    const own = chainOf(host, chatId)[0]
    const spaces: NoteSpaces = gone?.spaces ?? (hasSpaceNotes(own) ? [own!.id] : 'all')
    const name = freeName(notes, spaces === 'all' ? 'global' : 'space', gone?.name.slice(0, MAX_KEPT_NAME) ?? (titleFrom(text) || UNTITLED))
    const saved = saveNote(host, chatId, { name, description: gone?.description.slice(0, MAX_DESCRIPTION), body: text, spaces }, undefined, 'refuse', true)
    if (doc) {
      doc.note = saved
      sent(doc, text)
    }
    know(saved.path, text)
    state.notice = {
      text: gone ? `“${gone.name}” was deleted while you typed. Your text is kept as “${saved.name}”.` : `Your last typing is kept as “${saved.name}”.`,
      tone: 'warning',
    }
    if (!state.open) openNote(state, saved)
  }

  // Opens a note, in an editor of its own unless it's the one already open.
  const openNote = (state: PopupState, note: Note) => {
    if (state.open !== note.key || !docOf(state)) newEditor(state, note)
    state.open = note.key
    delete docOf(state)!.auto
    delete state.jump
    delete state.describing
    delete state.quiet
    delete state.sharing
  }

  return {
    id: 'notes',
    name: 'Notes',
    summary: 'Your own notes, in a popup over the chat',
    docs: 'https://kothar.sh/docs/extensions/notes/',
    description:
      'Your notes, as in Obsidian or Apple Notes: Markdown files, each shared with every space, some or none, in a popup over the chat (⌘⇧N) ' +
      'with search, pins, tags, [[links]] and a live-preview editor. Agents read and write them with tools when you ' +
      'ask; nothing goes into their prompts.',
    enabledByDefault: true,
    // How an open note reads, as Obsidian's readable line length and font size. A change shows at once in an open popup.
    settings: [
      {
        key: 'lineWidth',
        label: 'Text width',
        description: 'How wide a note’s text runs: a narrow or medium column in the middle, or the full width.',
        type: 'select',
        options: [
          { value: 'narrow', label: 'Narrow' },
          { value: 'medium', label: 'Medium' },
          { value: 'full', label: 'Full' },
        ],
        default: 'medium',
      },
      {
        key: 'textSize',
        label: 'Text size',
        description: 'How large a note’s text is.',
        type: 'select',
        options: [
          { value: 'small', label: 'Small' },
          { value: 'normal', label: 'Default' },
          { value: 'large', label: 'Large' },
        ],
        default: 'normal',
      },
    ],
    onSettingsChanged(_changed, { host }) {
      host.refresh()
    },
    tools: [
      {
        name: 'list_notes',
        description:
          'Lists the user’s notes this chat can reach: the ones shared with all spaces and with its space (in Home, every ' +
          'note), with each one’s description, scope (global: all spaces), ' +
          'file and tags. tag and folder narrow it. Use when the user mentions their notes.',
        inputSchema: {
          type: 'object',
          properties: {
            tag: { type: 'string', description: 'Only notes with this tag (or one under it, as ops covers ops/oncall)' },
            folder: { type: 'string', description: 'Only notes in this sub-folder of the notes folder, such as Daily' },
          },
        },
        offered: () => true,
        run: (input, { caller, host }) => filteredBy(notesFor(host, caller.id), input).map(listedNote),
      },
      {
        name: 'search_notes',
        description:
          'Searches the user’s notes this chat can reach (shared with all spaces or this space) for words, in names, descriptions and text, and gives ' +
          'the matching notes with a few matching lines each. tag:x (or #x) and path:x in the query filter, as in ' +
          'Obsidian. read_note reads one in full.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1 } }, required: ['query'] },
        offered: () => true,
        run({ query }, { caller, host }) {
          const parsed = parseQuery(oneLine(query))
          return searchNotes(filteredBy(notesFor(host, caller.id), {}, parsed), parsed.text)
            .slice(0, MAX_HIT_NOTES)
            .map((note) => ({ ...listedNote(note), lines: parsed.text ? hitsIn(note, parsed.text) : [] }))
        },
      },
      {
        name: 'read_note',
        description: 'Reads one of the user’s notes in full, by name.',
        inputSchema: { type: 'object', properties: { name: { type: 'string', minLength: 1 } }, required: ['name'] },
        offered: () => true,
        run({ name }, { caller, host }) {
          const note = find(notesFor(host, caller.id), name)
          if (!note) throw new Error(`No note named "${oneLine(name)}"; list_notes lists them`)
          return `${note.name}${note.description ? `: ${note.description}` : ''}\n${note.path}\n\n${bodyOf(note)}`
        },
      },
      {
        name: 'write_note',
        description:
          'Saves one of the user’s notes, only when the user asks. Replaces a note of the same name; a name that would ' +
          'share another note’s file is refused. A new note: scope "space" (the default) shares it with this space alone; ' +
          '"global" (or "all") with every space. Home has no space: its new notes are for every space. A note that\'s ' +
          'there keeps the spaces it\'s shared with (the user changes those in the Notes popup); to ' +
          'replace one that every space has, give scope "global". description is one ' +
          'optional line about it; left out, a note that\'s there keeps its own. To add to a note or change ' +
          'part of it, use edit_note instead.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: MAX_NAME },
            description: { type: 'string', maxLength: MAX_DESCRIPTION },
            body: { type: 'string' },
            scope: { type: 'string', enum: ['space', 'global', 'all'] },
            folder: { type: 'string', description: 'A sub-folder for a new note, such as Daily; a note already there stays put' },
          },
          required: ['name', 'body'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          rereadAll()
          const before = notesFor(host, caller.id)
          const saved = saveNote(host, caller.id, input)
          host.refresh()
          const replaced = !!before.find((note) => note.key === saved.key)
          changedNote(host, caller.id, saved, replaced ? 'edited' : 'new')
          const other = replaced ? undefined : before.find((note) => note.name.toLowerCase() === saved.name.toLowerCase())
          return { saved: listedNote(saved), replaced, ...(other && { alsoNamed: `Another note has this name too, and wasn’t changed: ${other.path}` }) }
        },
      },
      {
        name: 'edit_note',
        description:
          'Changes part of one of the user’s notes, only when the user asks, without rewriting the rest: old (a ' +
          'passage copied exactly from read_note, found once) is replaced by new, and/or append is added at the end, ' +
          'as for "add this to my log". The name must be the note’s exact name (letter case aside); scope picks one ' +
          'when both have a note of that name.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1 },
            old: { type: 'string', minLength: 1 },
            new: { type: 'string' },
            append: { type: 'string', minLength: 1 },
            scope: { type: 'string', enum: ['space', 'global', 'all'] },
          },
          required: ['name'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          if (input.old === undefined && input.append === undefined) throw new Error('Give old and new, or append')
          if (input.old !== undefined && input.new === undefined) throw new Error('Give new: the text that replaces old')
          rereadAll()
          const note = noteToDelete(notesFor(host, caller.id), input.name, input.scope)
          const body = editedBody(bodyOf(note), input)
          const saved = saveNote(host, caller.id, { name: note.name, description: note.description, body, scope: note.scope }, note, 'replace', true)
          host.refresh()
          changedNote(host, caller.id, saved, 'edited')
          return { saved: listedNote(saved) }
        },
      },
      {
        name: 'delete_note',
        description:
          'Deletes one of the user’s notes, by name, only when the user asks. Reaches the notes shared with this space (a ' +
          'subagent: its space’s) and with all spaces; a deleted note goes from every space it was shared with. The ' +
          'name must be the note’s exact name (letter case aside). scope ("space", or "global" for all spaces) picks ' +
          'one when both have a note of that name.',
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', minLength: 1 }, scope: { type: 'string', enum: ['space', 'global', 'all'] } },
          required: ['name'],
        },
        offered: () => true,
        run({ name, scope }, { caller, host }) {
          rereadAll()
          const note = noteToDelete(notesFor(host, caller.id), name, scope)
          removeNote(host, note)
          host.refresh()
          changedNote(host, caller.id, note, 'deleted')
          return { deleted: listedNote(note) }
        },
      },
    ],
    panels: [
      {
        id: 'notes',
        title: 'Notes',
        icon: 'note',
        placement: 'popup',
        shortcut: 'Mod+Shift+N',
        launcher: true,
        render(chat, { host, values }) {
          watchFor(host)
          const state = stateOf(chat.id)
          const notes = allNotes(host)
          if (state.fresh) {
            delete state.fresh
            // The note last changed that this chat's space sees, else any.
            const own = ownOf(host, chat)
            const here = own ? notes.filter((note) => showsIn(note, own.id)) : notes
            const recent = sortNotes(here.length ? here : notes, 'edited')[0]
            if (recent) {
              openNote(state, recent)
              state.quiet = true
            }
          }
          const lost = state.open && !docOf(state) ? notes.find((note) => note.key === state.open) : undefined
          if (lost) newEditor(state, lost)
          const doc = docOf(state)
          const open = state.open && doc ? noteIn(notes, doc) : undefined
          // A note deleted elsewhere closes.
          if (state.open && !open) {
            delete state.open
            delete state.doc
            delete state.describing
          }
          return {
            type: 'split',
            side: side(chat, host, notes, state),
            main: main(host, chat, open, state, notes, values),
            // When narrow, Kothar shows one side: the list, or the open note, but not one the popup reopened by itself
            // (quiet). With no notes at all it shows both (undefined), so "No notes yet" sits under New note.
            open: notes.length ? !!open && !state.quiet : undefined,
          }
        },
        // Opened from its launcher or keys: the search starts empty and the last note shows quietly, as on a first look.
        onOpen(chat) {
          const state = stateOf(chat.id)
          state.query = ''
          state.opens = (state.opens ?? 0) + 1
          delete state.deleted
          delete state.notice
          delete state.describing
          delete state.importing
          delete state.allRows
          delete state.sharing
          if (state.open) state.quiet = true
        },
        async onAction(sentAction: ExtensionAction, chat, { host }) {
          const state = stateOf(chat.id)
          // What was done in an open note names its editor (write@<id>), whichever note is open by now.
          const at = sentAction.name.indexOf('@')
          const action: ExtensionAction = at < 0 ? sentAction : { ...sentAction, name: sentAction.name.slice(0, at) }
          const from = at < 0 ? undefined : sentAction.name.slice(at + 1)
          const doc = from === undefined ? undefined : docs.get(from)
          // The list holds every note; a new one goes to the chat's own space (for all spaces in Home).
          rereadAll()
          const as = chat.id
          const own = ownOf(host, chat)
          const spaceNotes = !!own
          const notes = allNotes(host)
          const noteOf = (key: unknown) => {
            const note = notes.find((n) => n.key === key)
            if (!note) throw new Error('That note is gone')
            return note
          }
          // The note an action was done in.
          const actedOn = () => {
            const note = doc && noteIn(notes, doc)
            if (!note) throw new Error('That note is gone')
            return note
          }
          // Renames a note, its links to itself and every link to it following the new name; the open note stays open.
          const renameNote = (note: Note, fields: Record<string, unknown>) => {
            const name = oneLine(fields.name)
            const reach = reachOf(host, chat, note)
            const before = bodyOf(note)
            const body = relink(before, (target) => resolveLink(reach, target)?.key === note.key, name)
            const saved = saveNote(host, as, { ...fields, body, scope: note.scope }, note, 'refuse', true)
            follow(note, saved)
            for (const d of docs.values()) if (d.note.key === saved.key) delete d.auto
            // The editor gets the relinked text as a new note's would.
            if (state.open === saved.key && body !== before) newEditor(state, saved)
            if (saved.name !== note.name) {
              const changed = relinkEverywhere(host, note, saved.name, saved.key)
              if (changed) state.notice = { text: `Updated links in ${changed} ${changed === 1 ? 'note' : 'notes'}`, tone: 'muted' }
            }
          }
          // An action before the first look picks what's open itself.
          delete state.fresh
          delete state.renameError
          // Most actions leave the notice and the Undo line from before behind.
          if (!['write', ...LOOKING].includes(action.name)) delete state.notice
          if (![...LOOKING, ...EDITOR_SENT, 'undo'].includes(action.name)) delete state.deleted
          if (NOTE_ACTIONS.includes(action.name) && (from === undefined || from === state.doc)) delete state.quiet
          switch (action.name) {
            case 'search':
              state.query = String(action.value ?? '')
              return
            case 'open':
              openNote(state, noteOf(action.value))
              return
            // Enter in the search box: the best match opens, or a note named as typed is made, as a quick switcher does.
            case 'go': {
              const query = oneLine(action.value)
              state.query = String(action.value ?? '')
              if (!query) return
              const { parsed, matched } = lookup(host, notes).matching(query)
              // The first row the list shows: the best match, or with filters alone, the first in the order picked.
              const best = (parsed.text ? matched : ordered(matched, noteOrder(host)))[0]
              if (best) {
                openNote(state, best)
                return
              }
              if (query !== oneLine(parsed.text)) return
              const made = saveNote(host, as, { name: query, body: '', scope: spaceNotes ? 'space' : 'global' }, undefined, 'refuse', true)
              openNote(state, made)
              state.query = ''
              break
            }
            // Today's note: opened if it's there, else made in Daily/, from Templates/Daily when there's one.
            case 'today': {
              const scope: NoteScope = spaceNotes ? 'space' : 'global'
              const day = dayName(now())
              const found = notesFor(host, chat.id).find((n) => n.scope === scope && sameFile(n.folder ?? '', DAILY_DIR) && n.name === day)
              if (found) {
                openNote(state, found)
                return
              }
              const template = templatesIn(notesFor(host, chat.id)).find((t) => t.name.toLowerCase() === DAILY_TEMPLATE)
              const body = template ? fillTemplate(safeBody(template), day, now()) : `# ${day}\n\n`
              const made = saveNote(host, as, { name: day, body, scope, folder: DAILY_DIR }, undefined, 'refuse', true)
              openNote(state, made)
              state.query = ''
              break
            }
            // A new note from a template, named after it and the day, with its {{title}} and {{date}} filled in.
            case 'template': {
              const template = noteOf(action.value)
              const scope: NoteScope = spaceNotes ? 'space' : 'global'
              const name = freeName(notes, scope, `${template.name} ${dayName(now())}`.slice(0, MAX_NAME))
              const made = saveNote(host, as, { name, body: fillTemplate(safeBody(template), name, now()), scope }, undefined, 'refuse', true)
              openNote(state, made)
              state.query = ''
              break
            }
            case 'new':
            case 'create': {
              const asked = (action.value ?? {}) as { name?: unknown; scope?: unknown }
              const scope: NoteScope = (action.name === 'new' ? action.value : asked.scope) === 'global' || !spaceNotes ? 'global' : 'space'
              const name = action.name === 'create' ? oneLine(asked.name) : freeName(notes, scope, UNTITLED)
              const made = saveNote(host, as, { name, body: '', scope }, undefined, 'refuse', true)
              openNote(state, made)
              // An Untitled note takes its name from its first line.
              if (action.name === 'new') docOf(state)!.auto = true
              state.query = ''
              break
            }
            case 'write': {
              const text = String(action.value ?? '')
              const note = doc && noteIn(notes, doc)
              if (!doc || !note) {
                saveOrphan(as, host, notes, doc, text, state)
                break
              }
              const onDisk = safeBody(note)
              // The file changed outside Kothar since the editor last had it, and the editor's text isn't that change:
              // the editor's text is saved, and the other one kept beside it as a note of its own, so neither is lost.
              // The editor may have been shown the change and closed before the user picked one: the same then.
              const seen = known.get(note.path) ?? []
              const unseen = seen.length > 0 && !seen.includes(onDisk)
              const unpicked = doc.before !== undefined && doc.shown === onDisk && typedOver(doc.before, onDisk, text)
              const conflict = onDisk !== text && !!onDisk.trim() && (unseen || unpicked)
              if (conflict) keepCopy(as, host, notes, note, onDisk, state)
              let saved = saveNote(host, as, { name: note.name, description: note.description, body: text, scope: note.scope }, note, 'refuse', true)
              follow(note, saved)
              sent(doc, text)
              know(saved.path, text)
              if (doc.auto) {
                const title = titleFrom(text)
                if (title && title !== note.name) {
                  try {
                    const named = saveNote(host, as, { name: title, description: note.description, body: text, scope: note.scope }, saved, 'refuse', true)
                    follow(saved, named)
                    know(named.path, text)
                    saved = named
                  } catch {
                    // Another note has that name: it keeps the one it has until the line names a free one.
                  }
                }
              }
              // Other chats with the popup open see it when the watcher next looks; this editor already has the text.
              if (saved.key === note.key && !conflict) return
              break
            }
            // "Keep mine" in the editor over a version changed elsewhere: that version is kept as a note of its own
            // first; the editor's text follows as a write.
            case 'keep': {
              const note = doc && noteIn(notes, doc)
              const theirs = String(action.value ?? '')
              if (!doc || !note || !theirs.trim()) return
              keepCopy(as, host, notes, note, theirs, state)
              delete doc.before
              break
            }
            case 'jump': {
              const line = Number(action.value)
              if (!Number.isInteger(line) || line < 1) return
              state.jump = { key: `${now()}:${line}`, line }
              return
            }
            // A picture pasted or dropped into the editor: saved beside its note, in attachments/.
            case 'picture': {
              const note = doc && noteIn(notes, doc)
              const { path, data } = (action.value ?? {}) as { path?: unknown; data?: unknown }
              if (!note) throw new Error('The note this picture was pasted in is gone')
              if (typeof path !== 'string' || !PASTED_PICTURE.test(path)) throw new Error('A pasted picture goes in attachments/, named by letters, digits and dashes')
              if (typeof data !== 'string' || data.length > MAX_PICTURE_BASE64) throw new Error('That picture is too big (10 MB at most)')
              const file = join(dirname(note.path), ...path.split('/'))
              mkdirSync(dirname(file), { recursive: true })
              try {
                // Never over another picture that has the name.
                writeFileSync(file, Buffer.from(data, 'base64'), { flag: 'wx' })
              } catch (error) {
                state.notice = { text: (error as NodeJS.ErrnoException).code === 'EEXIST' ? `A picture named ${path} is already there; it shows instead` : errorText(error), tone: 'error' }
                break
              }
              return
            }
            // One click on a mention of the open note in another note: its first mention becomes a [[link]].
            case 'link-mention': {
              const open = actedOn()
              const other = noteOf(action.value)
              const text = readFileSync(other.path, 'utf8')
              const head = frontMatterOf(text)
              const body = text.slice(head.length)
              const linked = linkMention(body, open.name)
              if (linked === body) return
              writeFileSync(other.path, head + linked)
              rereadAll()
              state.notice = { text: `Linked “${other.name}” to “${open.name}”`, tone: 'muted' }
              break
            }
            case 'describe':
              state.describing = {}
              return
            case 'pin': {
              const note = noteOf(action.value)
              saveNote(host, as, { name: note.name, description: note.description, body: bodyOf(note), scope: note.scope, pinned: !note.pinned }, note, 'refuse', true)
              break
            }
            case 'sharing':
              noteOf(action.value)
              state.sharing = String(action.value)
              return
            // A switch in the open note's Shared with list. All spaces off leaves the space the popup is in (none in
            // Home); a space switched off while All spaces is on leaves every other space.
            case 'share': {
              const note = actedOn()
              const here = own?.id
              const spaces = spacesOf(host).map((space) => space.id)
              let next: NoteSpaces
              if (action.value === 'all') next = note.spaces === 'all' ? (here ? [here] : []) : 'all'
              else {
                const id = String(action.value)
                if (!spaces.includes(id)) throw new Error('That space is gone')
                const now = note.spaces === 'all' ? spaces : note.spaces
                next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id]
              }
              setSpaces(note, next)
              break
            }
            // Done: the list of spaces closes, and the note's text shows again.
            case 'shared':
              delete state.sharing
              break
            case 'reveal':
              await host.reveal(noteOf(action.value).path)
              return
            case 'folder': {
              const dir = globalDir(host)
              // A folder that has no notes yet is made, so there's something to show.
              mkdirSync(dir, { recursive: true })
              await host.reveal(dir)
              return
            }
            // The note joins the space's context files, as the user adding it in Context does; a subagent's space too.
            case 'context':
              host.addContextFile(chat.id, noteOf(action.value).path)
              return
            // A #tag clicked in a note: the search narrows to it, joining what's there. In a narrow popup the list
            // shows, with the note still open behind it.
            case 'tag': {
              const tag = String(action.value ?? '').trim().replace(/^#/, '')
              if (!tag || /\s/.test(tag)) return
              const words = state.query.split(/\s+/).filter(Boolean)
              if (!parseQuery(state.query).tags.includes(tag.toLowerCase())) state.query = [`#${tag}`, ...words].join(' ')
              state.opens = (state.opens ?? 0) + 1
              state.quiet = true
              return
            }
            case 'rows':
              state.allRows = !!action.value
              return
            case 'sort-notes':
              saveOrder(host, 'notes', NOTE_SORTS, action.value)
              break
            // A [[link]] clicked in the editor: its note opens, made first if there's none, in this space (all spaces
            // for Home), as Obsidian does.
            case 'link': {
              const target = oneLine(action.value)
              if (!target) return
              const found = resolveLink(reachOf(host, chat, doc && noteIn(notes, doc)), target)
              if (found) {
                openNote(state, found)
                return
              }
              const made = saveNote(host, as, { name: target, body: '' }, undefined, 'refuse', true)
              openNote(state, made)
              break
            }
            case 'cancel':
              delete state.describing
              return
            case 'described': {
              const { description } = (action.value ?? {}) as Record<string, unknown>
              const note = actedOn()
              try {
                renameNote(note, { name: note.name, description })
                delete state.describing
              } catch (error) {
                // Shown above the form, which keeps what the user typed (same key, same starting value).
                state.describing = { error: errorText(error) }
                return
              }
              break
            }
            // The open note renamed in place from its heading: its description kept. A clash shows under the heading.
            case RENAME_OPEN: {
              const note = actedOn()
              const name = oneLine(action.value)
              if (!name || name === note.name) return
              try {
                renameNote(note, { name, description: note.description })
              } catch (error) {
                state.renameError = errorText(error)
              }
              break
            }
            // A row renamed in place in the list: a new name, its description kept. A clash shows as a notice.
            case RENAME_ROW: {
              const { key, text } = (action.value ?? {}) as { key?: unknown; text?: unknown }
              const note = noteOf(key)
              const name = oneLine(text)
              if (!name || name === note.name) return
              try {
                renameNote(note, { name, description: note.description })
              } catch (error) {
                state.notice = { text: errorText(error), tone: 'error' }
              }
              break
            }
            case 'delete': {
              const note = noteOf(action.value)
              const linkedFrom = backlinksOf(reachOf(host, chat, note), note).map((n) => n.name)
              state.deleted = { name: note.name, scope: note.scope, file: note.file, text: readFileSync(note.path, 'utf8'), linkedFrom }
              removeNote(host, note)
              if (state.open === action.value) {
                delete state.open
                delete state.doc
              }
              delete state.describing
              break
            }
            case 'undo': {
              const gone = state.deleted
              if (!gone) return
              delete state.deleted
              // Another note took its file meanwhile: it comes back in a free one beside it. Its front matter brings back the
              // spaces it showed in.
              const file = host.storage.read(gone.file) === undefined ? gone.file : freeFile(host, notes, gone.file)
              host.storage.write(file, gone.text)
              rereadAll()
              const back = allNotes(host).find((n) => n.file === file)
              if (back) openNote(state, back)
              break
            }
            case 'importing':
              state.importing = true
              return
            case 'cancel-import':
              delete state.importing
              return
            case 'import': {
              const raw = typeof action.value === 'string' ? action.value : String((action.value as { path?: unknown })?.path ?? '')
              const path = raw.trim().replace(/^~(?=$|\/)/, process.env.HOME ?? '~')
              if (!path) return
              try {
                const result = importFolder(path, globalDir(host))
                // Imported into a space: the notes show there alone, as a new note made there would; in Home, everywhere.
                const stamp = own ? [own.id] : undefined
                if (stamp) {
                  for (const file of result.written) {
                    try {
                      setSpaces({ path: file, file } as Note, stamp)
                    } catch {
                      // Gone meanwhile.
                    }
                  }
                }
                delete state.importing
                const parts = [`${result.notes} ${result.notes === 1 ? 'note' : 'notes'}`]
                if (result.attachments) parts.push(`${result.attachments} ${result.attachments === 1 ? 'picture or file' : 'pictures and files'}`)
                const skipped = result.skipped ? `; ${result.skipped} already here` : ''
                const left = leftOutLine(result.left, 'imported')
                state.notice = { text: `Imported ${parts.join(' and ')}${skipped}${left ? `. ${left}` : ''}`, tone: left ? 'warning' : 'muted' }
              } catch (error) {
                state.notice = { text: errorText(error), tone: 'error' }
              }
              break
            }
            default:
              throw new Error(`Unknown action "${action.name}"`)
          }
          // Other chats showing the same notes draw them again; this one draws after its action anyway.
          watcher.seen()
          host.refresh()
        },
      },
    ],
    // onStop is only called for an extension that started.
    // Space notes from before sharing move into the one folder (it's checked again whenever notes are read).
    onStart({ host }) {
      migrateSpaceNotes(host)
    },
    onStop() {
      watcher.closeAll()
    },
    // A deleted space's notes stay: a note shared with it no longer is, and one shared with it alone is left shared
    // with no space (Home still sees it). Notes it still kept from before sharing move over first.
    onChatRemoved(chat: ChatDetail, { host }) {
      states.delete(chat.id)
      if (chat.parentId !== undefined) return
      try {
        migrateSpaceNotes(host)
      } catch {
        // Its folder went first.
      }
      if (unshareSpace(host, chat.id)) host.refresh()
    },
  }
}

export default createNotesExtension()
