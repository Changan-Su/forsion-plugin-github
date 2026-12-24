// 假宿主:内存里的智库 + databases.mutate(先改内存、稍后落盘、撞版本重放)+ Web Locks。
import { readFileSync } from 'node:fs'
export const SRC = readFileSync(new URL('../main.js', import.meta.url), 'utf8')
export const makeGithub = new Function(`${readFileSync(new URL('./fake-github.js', import.meta.url), 'utf8')};return makeGithub`)()
export const core = new Function(`${SRC.split('/* @@HOST */')[0]};return core`)()
export const real = globalThis.setTimeout
export const sleep = (ms) => new Promise((r) => real(r, ms))
const SPEED = 200 // 插件里的等待按 1/200 走

export function makeLocks() {
  const held = [], pending = []
  const pump = () => {
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i]
      const clash = [...held, ...pending.slice(0, i)].some((h) => h.name === p.name && !(h.mode === 'shared' && p.mode === 'shared'))
      if (clash) continue
      pending.splice(i--, 1); held.push(p)
      Promise.resolve().then(() => p.cb({ name: p.name, mode: p.mode })).then(p.ok, p.no).finally(() => { held.splice(held.indexOf(p), 1); pump() })
    }
  }
  return {
    request(name, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = {} }
      const mode = opts.mode || 'exclusive'
      if (opts.ifAvailable && [...held, ...pending].some((h) => h.name === name && !(h.mode === 'shared' && mode === 'shared'))) return Promise.resolve(cb(null))
      return new Promise((ok, no) => {
        const p = { name, mode, cb, ok, no }
        pending.push(p)
        opts.signal?.addEventListener('abort', () => { const i = pending.indexOf(p); if (i >= 0) { pending.splice(i, 1); no(new DOMException('', 'AbortError')); pump() } })
        pump()
      })
    },
    query: async () => ({ held: held.map(({ name, mode }) => ({ name, mode })), pending: pending.map(({ name, mode }) => ({ name, mode })) }),
  }
}

/** 一台「电脑」:重开插件(boot)之间共用 vault / data / secrets。 */
export function makeHost(g, o = {}) {
  const h = {
    g, vault: new Map(), data: new Map(), appData: new Map(), secrets: new Map([['token', g.token]]), root: '/vault', locale: 'zh', notes: [], writes: 0, opened: [], locks: makeLocks(), ls: new Map(), page: null, views: {}, wins: new Set(), file: 'Plugins/github/星标.db',
    db: (path = h.file) => JSON.parse(h.vault.get(path)), row: (id, path) => h.db(path).rows.find((r) => r.id === `gh-${id}`),
    /** 用户在界面里改:直接落盘 */
    user(fn, path = h.file) { const d = h.db(path); fn(d); h.vault.set(path, JSON.stringify(d)) },
    cell(id, col, v, path = h.file) { h.user((d) => { const c = d.rows.find((r) => r.id === `gh-${id}`).cells; if (v === undefined) delete c[col]; else c[col] = v }, path) }, ...o,
  }
  const layer = (m) => ({
    readText: async (p) => { if (h.readFails?.(p)) throw new Error('EIO'); return m.has(p) ? m.get(p) : null },
    remove: async (p) => void m.delete(p),
    write: async (p, d) => { if (h.crashAt?.(`data:${p}`)) throw new Error('CRASH'); await h.slowWrite?.(p); m.set(p, d) },
  })
  h.boot = () => {
    let disposed = false
    const live = () => { if (disposed) throw new Error('plugin-disposed') }
    const doc = new EventTarget(), win = Object.assign(new EventTarget(), { open: (u) => h.opened.push(u) })
    const ctx = {
      getLocale: () => h.locale, subscribeLocale: () => () => {}, addStyle() {}, notify: (m, x) => h.notes.push({ m, ...x }), commands: {},
      registerCommand: (c) => { ctx.commands[c.id] = c }, registerSettingsPage: (p) => { h.page = p }, registerView: (v) => { h.views[v.id] = v },
      ui: { mountEmptyState: (el, e) => { el.empty = e; return { dispose() { el.empty = null } } }, setViewHead() {} },
      net: { request: (...a) => { live(); return g.request(...a) } },
      secrets: { get: async (k) => { if (h.locked) throw Object.assign(new Error('x'), { code: 'secrets_locked' }); return h.secrets.get(k) ?? null }, set: async (k, v) => { if (h.noSecrets) throw new Error('x'); h.secrets.set(k, v) }, delete: async (k) => void h.secrets.delete(k), has: async (k) => { if (h.locked) throw new Error('x'); return h.secrets.has(k) } },
      storage: { ...layer(h.appData), vault: () => (h.root ? layer(h.data) : null) },
      databases: {
        subscribe(cb, paths) { const x = real(() => cb({ ready: true, databases: paths.filter((p) => h.vault.has(p) && !h.hidden).map((path) => ({ path })) }), 1); return () => clearTimeout(x) },
        mutate(p, fn) {
          if (!h.vault.has(p) || h.refuse) return false
          const probe = h.db(p), a = fn(structuredClone(probe)), b = fn(structuredClone(probe))
          if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('mutate 回调不是纯函数')
          if (!a) return false
          real(() => { h.midWrite?.(); if (!h.vault.has(p)) return; const next = fn(h.db(p)); if (next && !h.dropWrite) { h.vault.set(p, JSON.stringify(next)); h.writes++; h.afterWrite?.() } }, 2)
          return true
        },
      },
      app: {
        vaultRoot: () => h.root, vaultKind: 'local', workFolder: () => 'Plugins/github', openFile: (p) => h.opened.push(p), openSettings: (x) => h.opened.push(`settings:${x}`),
        listFiles: async () => [...h.vault.keys()], readFile: async (p) => (h.vault.has(p) ? h.vault.get(p) : null),
        writeFileScoped: async (p, text, root, { create } = {}) => { live(); if (root !== h.root) throw new Error('stale'); if (h.crashAt?.('create')) throw new Error('CRASH'); h.beforeCreate?.(p); if (create && h.vault.has(p)) return false; h.vault.set(p, text); h.writes++; return true },
      },
    }
    h.tweak?.(ctx)
    // 和浏览器一样:一个窗口写了,别的窗口收到 storage 事件,自己收不到
    const tell = (key, newValue) => { for (const w of h.wins) if (w !== win) real(() => w.dispatchEvent(Object.assign(new Event('storage'), { key, newValue })), 0) }
    const localStorage = { getItem: (k) => h.ls.get(k) ?? null, setItem: (k, v) => { h.ls.set(k, String(v)); tell(k, String(v)) }, removeItem: (k) => { h.ls.delete(k); tell(k, null) } }
    h.wins.add(win)
    const st = (fn, ms) => real(fn, Math.min(ms, 60_000) / SPEED)
    const si = (fn, ms) => { const x = setInterval(fn, Math.max(1, ms / SPEED)); x.unref?.(); return x }
    const dispose = new Function('ctx', 'setTimeout', 'setInterval', 'localStorage', 'navigator', 'document', 'window', SRC)(ctx, st, si, localStorage, { locks: h.locks }, doc, win)
    return { ctx, win, stop: () => { disposed = true; h.wins.delete(win); dispose() } }
  }
  h.status = () => JSON.parse(h.ls.get('plugin.github.status') || '{}')
  h.idle = async (ms = 8000) => {
    const end = Date.now() + ms
    for (let calm = 0; calm < 4;) {
      if (Date.now() > end) throw new Error('等同步结束超时: ' + JSON.stringify(h.status()))
      await sleep(4)
      calm = (await h.locks.query()).held.some((l) => l.name.startsWith('forsion-github')) ? 0 : calm + 1
    }
    return h.status()
  }
  /** 开一次 Forsion、点一次立即同步,然后关掉。 */
  h.sync = async (during) => {
    const p = h.boot()
    await h.idle(); h.notes.length = 0
    p.ctx.commands['github.sync'].run()
    await sleep(8)
    if (during) await during(p)
    const s = await h.idle()
    p.stop()
    return s
  }
  return h
}
