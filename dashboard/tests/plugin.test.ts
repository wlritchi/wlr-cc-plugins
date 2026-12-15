import { expect, mock, test } from 'claude-code/testing'
import type { On, UiPane } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const ROOT = '/project'
const HOME = '/home/user'
const PATH = `${HOME}/.claude/projects/-project/dashboard.md`
const OLD_PATH = `${ROOT}/.claude/local/dashboard.md`
const DATA = `${HOME}/.claude/plugins/data/dashboard`

type Fake = {
  files: Map<string, string>
  dirs: Set<string>
  panes: UiPane[]
  cwd: string
  sessionId: string
}

type FakeOptions = {
  isPlaced?: boolean
  root?: string
  cwd?: string
  dirs?: string[]
  store?: Record<string, unknown>
  env?: Record<string, string>
  hasData?: boolean
}

// Answers the engine calls the plugin makes, from memory.
function fake(on: On, files: Record<string, string>, options: FakeOptions | boolean = {}): Fake {
  const {
    isPlaced = true,
    root = ROOT,
    cwd = root,
    dirs = [`${ROOT}/.git`],
    store = {},
    env = { HOME },
    hasData = true,
  } = typeof options === 'boolean' ? { isPlaced: options } : options
  const state: Fake = {
    files: new Map(Object.entries(files)),
    dirs: new Set(dirs),
    panes: [],
    cwd,
    sessionId: 'session-1',
  }
  let tick = 0
  mock.clock(on)
  mock.store(on, store)
  mock.env(on, env)
  on('session.root', () => ({ value: root }))
  on('session.cwd', () => ({ value: state.cwd }))
  on('session.id', () => ({ value: state.sessionId }))
  on('process.hookEnv', () =>
    hasData
      ? { value: { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_CODE_SESSION_ID: state.sessionId } }
      : { deny: 'no data folder' },
  )
  on('fs.exists', ($, e) => ({ value: state.files.has(e.path) || state.dirs.has(e.path) }))
  on('fs.stat', ($, e) => ({
    value: {
      kind: state.dirs.has(e.path) ? ('dir' as const) : ('file' as const),
      size: 0,
      mtimeMs: ++tick,
      isLink: false,
    },
  }))
  on('fs.read', ($, e) => {
    const text = state.files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('fs.write', ($, e) => {
    state.files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.list', ($, e) => ({
    value: [...state.dirs]
      .filter(dir => dir.startsWith(`${e.path}/`) && !dir.slice(e.path.length + 1).includes('/'))
      .map(dir => ({
        name: dir.slice(e.path.length + 1),
        kind: 'dir' as const,
        size: 0,
        mtimeMs: 0,
        isLink: false,
      })),
  }))
  on('process.run', ($, e) => {
    const [command, , , path] = e.argv
    if (command !== 'rm' || path === undefined) {
      return { deny: 'not faked' }
    }
    state.files.delete(path)
    return {
      value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('ui.panes', () => ({ value: state.panes }))
  on('ui.open', ($, e) => {
    if (!state.panes.some(pane => pane.id === e.id)) {
      state.panes.push({ id: e.id, title: e.title ?? e.id, isShown: true, isFocused: false, isPlaced })
    }
    return { value: isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'narrow' } }
  })
  on('ui.close', ($, e) => {
    state.panes = state.panes.filter(pane => pane.id !== e.id)
    return { value: undefined }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  // The engine's own drawing: the footer's mode labels, and an empty band.
  on('ui.render', ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return e.component === 'SessionMode'
      ? Box({ children: e.props.modes.map(mode => Text({ children: mode })) })
      : Box({})
  })
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))

  return state
}

// The footer's dashboard label, or undefined when it adds none.
async function footerText($: Engine): Promise<string | undefined> {
  const ui = await $.ui.mount({
    plugin: 'dashboard',
    surface: 'terminal',
    component: 'SessionMode',
    props: { modes: [] },
  })
  const found = await ui.find({ type: 'Text', text: /open dashboard item/ })
  await ui.unmount()

  return found?.text
}

const PANE_PROPS = {
  title: 'Dashboard',
  isFocused: false,
  bodyColumns: 60,
  placement: 'dock' as const,
  scroll: { offset: 0, bodyRows: 20 },
  view: {},
}

test('a pane draws items and a press checks one off in the file', async ($, on) => {
  const state = fake(on, { [PATH]: '# Needs you\n- [ ] Pick a widget\n- [x] Done thing\n' })
  const ran = await $.command.run({
    command: 'dashboard',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })
  expect(ran.text).toBe('Dashboard panel shown')
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'dashboard',
      surface,
      component: 'Pane',
      requestId: 'dashboard',
      props: PANE_PROPS,
    })
    expect((await ui.find({ key: 'item:0:1' }))?.props.label).toBe('☐')
    expect((await ui.find({ key: 'item:0:2' }))?.props.label).toBe('☑')
    await ui.unmount()
  }

  const ui = await $.ui.mount({
    plugin: 'dashboard',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'dashboard',
    props: PANE_PROPS,
  })
  await ui.press({ key: 'item:0:1' })
  expect(state.files.get(PATH)).toBe('# Needs you\n- [x] Pick a widget\n- [x] Done thing\n')
  expect((await ui.find({ key: 'item:0:1' }))?.props.label).toBe('☑')
  expect(await footerText($)).toBeUndefined()
  await ui.unmount()
})

test('the first prompt carries open items; later prompts carry user changes', async ($, on) => {
  const state = fake(on, { [PATH]: '- [ ] Approve the deploy\n' })
  const origin = { kind: 'composer' as const }

  const first = await $.prompt.submit({ text: 'hi', wait: false, origin })
  expect(first.context?.[0]).toContain('Approve the deploy')
  expect(state.panes.map(pane => pane.id)).toEqual(['dashboard'])
  expect(await footerText($)).toBeUndefined()

  const quiet = await $.prompt.submit({ text: 'next', wait: false, origin })
  expect(quiet.context).toBeUndefined()

  state.files.set(PATH, '- [x] Approve the deploy\n')
  const changed = await $.prompt.submit({ text: 'again', wait: false, origin })
  expect(changed.context?.[0]).toContain('Checked off: "Approve the deploy"')
  expect(state.panes).toEqual([])
})

test('a pane the person closed stays closed until a new item appears', async ($, on) => {
  const state = fake(on, { [PATH]: '- [ ] First\n' })
  const origin = { kind: 'composer' as const }

  await $.prompt.submit({ text: 'hi', wait: false, origin })
  expect(state.panes.map(pane => pane.id)).toEqual(['dashboard'])

  const ui = await $.ui.mount({
    plugin: 'dashboard',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'dashboard',
    props: PANE_PROPS,
  })
  await ui.press({ key: 'hide' })
  await ui.unmount()
  expect(state.panes).toEqual([])
  expect(await footerText($)).toBe('1 open dashboard item · /dashboard')
  await $.prompt.submit({ text: 'next', wait: false, origin })
  expect(state.panes).toEqual([])

  state.files.set(PATH, '- [ ] First\n- [ ] Second\n')
  await $.prompt.submit({ text: 'again', wait: false, origin })
  expect(state.panes.map(pane => pane.id)).toEqual(['dashboard'])
})

test('the footer shows the count only while the pane is not drawn', async ($, on) => {
  const state = fake(on, { [PATH]: '- [ ] First\n- [ ] Second\n' }, false)
  const origin = { kind: 'composer' as const }

  await $.prompt.submit({ text: 'hi', wait: false, origin })
  expect(await footerText($)).toBe('2 open dashboard items · /dashboard')

  const pane = state.panes[0]
  if (pane !== undefined) {
    pane.isPlaced = true
  }
  await $.prompt.submit({ text: 'next', wait: false, origin })
  expect(await footerText($)).toBeUndefined()
})

test('/dashboard toggles the pane', async ($, on) => {
  const state = fake(on, { [PATH]: '- [ ] First\n' })
  const run = async (): Promise<string | undefined> =>
    (
      await $.command.run({
        command: 'dashboard',
        args: '',
        origin: { kind: 'composer' },
        presentation: { isFullscreen: true, columns: 160 },
      })
    ).text

  expect(await run()).toBe('Dashboard panel shown')
  expect(state.panes.map(pane => pane.id)).toEqual(['dashboard'])
  expect(await run()).toBe('Dashboard panel hidden')
  expect(state.panes).toEqual([])
  expect(await footerText($)).toBe('1 open dashboard item · /dashboard')
  expect(await run()).toBe('Dashboard panel shown')
  expect(await footerText($)).toBeUndefined()
})

test('the command row draws without the plugin-name prefix', async ($, on) => {
  fake(on, {})
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'dashboard',
      surface,
      component: 'CommandOutput',
      props: { command: 'dashboard', args: '', text: 'dashboard: Dashboard panel shown', isErrored: false },
    })
    expect(await ui.find({ type: 'Text', text: 'Dashboard panel shown' })).toBeDefined()
    await ui.unmount()
  }
})

test('the footer label follows the open count on each surface', async ($, on) => {
  fake(on, { [PATH]: '- [ ] First\n- [ ] Second\n' }, false)
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  for (const surface of ['terminal', 'desktop'] as const) {
    const footer = await $.ui.mount({
      plugin: 'dashboard',
      surface,
      component: 'SessionMode',
      props: { modes: ['focus'] },
    })
    expect(await footer.find({ type: 'Text', text: 'focus' })).toBeDefined()
    expect(await footer.find({ type: 'Text', text: '2 open dashboard items · /dashboard' })).toBeDefined()
    await footer.unmount()
  }
})

const WORKTREE = `${ROOT}/.claude/worktrees/wt`
const WORKTREE_PATH = `${WORKTREE}/.claude/local/dashboard.md`
const WORKTREE_FILES = {
  [PATH]: '- [ ] Project item\n',
  [WORKTREE_PATH]: '- [ ] Worktree item\n',
  [`${WORKTREE}/.git`]: `gitdir: ${ROOT}/.git/worktrees/wt\n`,
}

async function paneLabels($: Engine): Promise<string[]> {
  const ui = await $.ui.mount({
    plugin: 'dashboard',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'dashboard',
    props: PANE_PROPS,
  })
  const labels = (await ui.findAll({ type: 'Text' }))
    .map(found => found.text ?? '')
    .filter(text => /^(Project|Worktree)/.test(text))
  await ui.unmount()

  return labels
}

test('inside a worktree the pane shows the project and the worktree dashboards', async ($, on) => {
  const state = fake(on, WORKTREE_FILES, { cwd: `${WORKTREE}/src` })
  const first = await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(first.context?.length).toBe(3)
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: wt'])
  expect(await footerText($)).toBeUndefined()

  // The shell can go back to the main checkout after a `cd`. The worktree stays.
  state.cwd = ROOT
  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: wt'])
})

test('a move into a different worktree replaces the worktree dashboard', async ($, on) => {
  const other = `${ROOT}/.claude/worktrees/other`
  const state = fake(
    on,
    {
      ...WORKTREE_FILES,
      [`${other}/.git`]: `gitdir: ${ROOT}/.git/worktrees/other\n`,
      [`${other}/.claude/local/dashboard.md`]: '- [ ] Other item\n',
    },
    { cwd: WORKTREE },
  )
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: wt'])

  state.cwd = other
  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: other'])
})

test('a removed worktree drops its dashboard', async ($, on) => {
  const state = fake(on, WORKTREE_FILES, { cwd: WORKTREE })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: wt'])

  state.cwd = ROOT
  state.files.delete(`${WORKTREE}/.git`)
  state.files.delete(WORKTREE_PATH)
  await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual([])
})

// Stands in for the engine, which runs the Write tool.
function fakeWrite(on: On, state: Fake): void {
  on('tool.call', ($, e) => {
    if (e.tool !== 'Write') {
      return { deny: 'not faked' }
    }
    state.files.set(e.file_path, e.content)
    return {
      result: { type: 'create' as const, filePath: e.file_path, content: e.content, structuredPatch: [] },
    }
  })
}

test('a write inside a worktree of the project enters that worktree', async ($, on) => {
  const files: Record<string, string> = { ...WORKTREE_FILES }
  delete files[WORKTREE_PATH]
  const state = fake(on, files)
  fakeWrite(on, state)
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual([])

  await $.tool.call({ tool: 'Write', file_path: WORKTREE_PATH, content: '- [ ] Worktree item\n' })
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: wt'])
  // The model wrote the worktree dashboard, so the next prompt does not repeat it.
  const next = await $.prompt.submit({ text: 'next', wait: false, origin: { kind: 'composer' } })
  expect(next.context).toBeUndefined()
})

test('a write inside a worktree of another repository does not enter it', async ($, on) => {
  const elsewhere = '/elsewhere/.claude/worktrees/wt'
  const state = fake(on, {
    [PATH]: '- [ ] Project item\n',
    [`${elsewhere}/.git`]: 'gitdir: /elsewhere/.git/worktrees/wt\n',
  })
  fakeWrite(on, state)
  await $.tool.call({
    tool: 'Write',
    file_path: `${elsewhere}/.claude/local/dashboard.md`,
    content: '- [ ] Other item\n',
  })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual([])
})

test('after a restart the stored worktree still applies', async ($, on) => {
  // A new process starts in the launch folder, with the worktree in the store.
  fake(on, WORKTREE_FILES, {
    dirs: [`${ROOT}/.git`, WORKTREE],
    store: { worktrees: { 'session-1': { top: WORKTREE, at: 0 } } },
  })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual(['Project', 'Worktree: wt'])
})

test('a worktree dashboard alone draws no heading', async ($, on) => {
  const files: Record<string, string> = { ...WORKTREE_FILES }
  delete files[PATH]
  fake(on, files, { cwd: WORKTREE })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual([])
  expect(await footerText($)).toBeUndefined()
})

test('a stored worktree that no longer exists is ignored', async ($, on) => {
  const files: Record<string, string> = { ...WORKTREE_FILES }
  delete files[`${WORKTREE}/.git`]
  fake(on, files, { store: { worktrees: { 'session-1': { top: WORKTREE, at: 0 } } } })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(await paneLabels($)).toEqual([])
})

test('a dashboard at the old place in the checkout moves to the project folder', async ($, on) => {
  const state = fake(on, { [OLD_PATH]: '- [ ] Old item\n' })
  const first = await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(state.files.get(PATH)).toBe('- [ ] Old item\n')
  expect(state.files.has(OLD_PATH)).toBe(false)
  expect(first.context?.[0]).toContain(PATH)
})

test('a session in a worktree moves the main checkout dashboard', async ($, on) => {
  const files: Record<string, string> = { ...WORKTREE_FILES, [OLD_PATH]: '- [ ] Old item\n' }
  delete files[PATH]
  const state = fake(on, files, { cwd: WORKTREE })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(state.files.get(PATH)).toBe('- [ ] Old item\n')
  expect(state.files.has(OLD_PATH)).toBe(false)
  expect(state.files.get(WORKTREE_PATH)).toBe('- [ ] Worktree item\n')
})

test('a dashboard at the old place stays when the new place has a different one', async ($, on) => {
  const state = fake(on, { [OLD_PATH]: '- [ ] Old item\n', [PATH]: '- [ ] New item\n' })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(state.files.get(OLD_PATH)).toBe('- [ ] Old item\n')
  expect(state.files.get(PATH)).toBe('- [ ] New item\n')
})

test('a dashboard at the old place goes when the new place has the same text', async ($, on) => {
  const state = fake(on, { [OLD_PATH]: '- [ ] Item\n', [PATH]: '- [ ] Item\n' })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(state.files.has(OLD_PATH)).toBe(false)
  expect(state.files.get(PATH)).toBe('- [ ] Item\n')
})

test('CLAUDE_CONFIG_DIR replaces ~/.claude', async ($, on) => {
  const path = '/config/projects/-project/dashboard.md'
  const state = fake(on, { [OLD_PATH]: '- [ ] Item\n' }, { env: { HOME, CLAUDE_CONFIG_DIR: '/config' } })
  await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(state.files.get(path)).toBe('- [ ] Item\n')
})

test('a long project path uses the cut folder that exists', async ($, on) => {
  const root = `/${'a'.repeat(250)}`
  const cut = `-${'a'.repeat(199)}-hash`
  const state = fake(on, {}, { root, dirs: [`${HOME}/.claude/projects`, `${HOME}/.claude/projects/${cut}`] })
  state.files.set(`${HOME}/.claude/projects/${cut}/dashboard.md`, '- [ ] Item\n')
  const first = await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
  expect(first.context?.[0]).toContain(`${cut}/dashboard.md`)
})

const USAGE = '# User dashboard'
const SUMMARY = { role: 'user' as const, text: 'Summary.', toolUses: [] }
const compact = (agentId?: string) =>
  ({ trigger: 'auto' as const, messages: [SUMMARY], ...(agentId === undefined ? {} : { agentId }) }) as const
const origin = { kind: 'composer' as const }

// The usage text among a result's context, or undefined.
const usageIn = (context: readonly string[] | undefined): string | undefined =>
  context?.find(text => text.startsWith(USAGE))

test('the first prompt carries the usage text once', async ($, on) => {
  fake(on, {})
  const first = await $.prompt.submit({ text: 'hi', wait: false, origin })
  expect(usageIn(first.context)).toContain(PATH)
  const next = await $.prompt.submit({ text: 'next', wait: false, origin })
  expect(next.context).toBeUndefined()
})

const usageFile = (sessionId: string) => `${DATA}/usage-${sessionId}.md`

test('the usage text is kept in a file for the SessionStart hook', async ($, on) => {
  const state = fake(on, {})
  await $.prompt.submit({ text: 'hi', wait: false, origin })
  expect(state.files.get(usageFile('session-1'))).toStartWith(USAGE)
  expect(state.files.get(usageFile('session-1'))).toContain(PATH)
})

test('a usage file that cannot be written does not stop the usage text', async ($, on) => {
  fake(on, {}, { hasData: false })
  on('ui.log', () => ({ value: undefined }))
  const first = await $.prompt.submit({ text: 'hi', wait: false, origin })
  expect(usageIn(first.context)).toContain(PATH)
})

test('after a compaction the next prompt carries the dashboard but not the usage text', async ($, on) => {
  fake(on, { [PATH]: '- [ ] Approve the deploy\n' })
  on('session.compact', () => ({ messages: [SUMMARY] }))
  await $.prompt.submit({ text: 'hi', wait: false, origin })

  await $.session.compact(compact('subagent-1'))
  expect((await $.prompt.submit({ text: 'next', wait: false, origin })).context).toBeUndefined()

  await $.session.compact(compact())
  const after = await $.prompt.submit({ text: 'again', wait: false, origin })
  expect(after.context?.length).toBe(1)
  expect(after.context?.[0]).toContain('Approve the deploy')
})

test('/clear sends the usage text again and moves its file to the new session', async ($, on) => {
  const state = fake(on, {})
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.prompt.submit({ text: 'hi', wait: false, origin })
  await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { id: 'session-1' } })
  expect(state.files.has(usageFile('session-1'))).toBe(false)

  state.sessionId = 'session-2'
  expect(usageIn((await $.prompt.submit({ text: 'next', wait: false, origin })).context)).toContain(PATH)
  expect(state.files.get(usageFile('session-2'))).toContain(PATH)
})

test('a reload keeps the usage file', async ($, on) => {
  const state = fake(on, {})
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.prompt.submit({ text: 'hi', wait: false, origin })
  await $.session.end({ reason: 'unload', sessionId: 'session-1', resume: { id: 'session-1' } })
  expect(state.files.has(usageFile('session-1'))).toBe(true)
})

test('the plugin adds no system prompt section', async ($, on) => {
  fake(on, {})
  on('prompt.compose', () => ({ sections: [] }))
  const composed = await $.prompt.compose({
    model: 'model',
    promptModel: 'model',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  expect(composed.sections).toEqual([])
})
