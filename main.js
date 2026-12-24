/**
 * GitHub:星标同步成一张数据库「星标.db」;等我处理的 Issue / PR 现查,不进智库。只读,只访问 api.github.com。
 *
 * 前半段 core 是纯函数(check.mjs 单独拿出来测),后半段接宿主。
 * 会丢用户内容的几条规矩:
 *  - 单元格只有还等于插件上次写的值才更新。上次写的值以散列存在同一行的隐藏键 `_gh` 里,跟着表走;没有这个键就全当用户的。
 *  - 行的正文、用户加的列、「我的标签」「打算怎么用」从不写。
 *  - 用户删掉的行不再加回来,靠本机记录 ledger.json。记录读不到就停,记录没了但表还在就先问,都不当成第一次同步。
 *  - 星标全部翻完、并且重取一遍仍然没有的,才标「已取消」。
 *  - 等我处理的查询失败或没查全时,留着上次的列表。
 */
const core = (() => {
  const API = 'https://api.github.com'
  const WORDS = {
    zh: {
      file: '星标', on: '收藏中', off: '已取消', table: '全部', board: '按语言',
      cols: { title: '仓库', tags: '我的标签', desc: '说明', use: '打算怎么用', lang: '语言', stars: '星数', at: '收藏于', state: '在 GitHub', url: '链接' },
    },
    en: {
      file: 'Stars', on: 'Starred', off: 'Unstarred', table: 'All', board: 'By language',
      cols: { title: 'Repository', tags: 'My tags', desc: 'Description', use: 'Plan to use for', lang: 'Language', stars: 'Stars', at: 'Starred on', state: 'On GitHub', url: 'Link' },
    },
  }
  // 「收藏于」用文字列:日历会把每张带日期列的表都画出来,几千个仓库会涌进去
  const COL_TYPES = { title: 'text', tags: 'multiselect', desc: 'text', use: 'text', lang: 'select', stars: 'number', at: 'text', state: 'select', url: 'url' }
  const OURS = ['title', 'desc', 'lang', 'stars', 'at', 'state', 'url'] // 顺序就是 _gh 里的顺序,只能往后加
  const MARK = '_gh'

  /** 带代号的错误。界面按 code 选文案,detail 只放不含个人内容的短词(接口名、状态码)。 */
  const fail = (code, detail, extra) => Object.assign(new Error(detail ? `${code}: ${detail}` : code), { code, detail: detail || '' }, extra)
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  const str = (v) => (typeof v === 'string' ? v : '')
  const line = (v) => str(v).replace(/\s+/g, ' ').trim()

  /** FNV-1a 两遍拼成 16 位十六进制:只用来认「这一格还是不是上次写的」。 */
  function hash(v) {
    const s = JSON.stringify(v === undefined || v === '' ? null : v)
    const run = (h) => { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16).padStart(8, '0') }
    return run(0x811c9dc5) + run(0x2f0b4c47)
  }
  const blank = (v) => v === undefined || v === null || v === ''
  const same = (a, b) => (blank(a) && blank(b)) || JSON.stringify(a) === JSON.stringify(b)
  const marksOf = (row) => { const m = str(row.cells[MARK]).split('.'); return OURS.map((_, i) => m[i] || '') }
  /** 这一格还是插件上次写的吗。没有标记的格子算用户的。 */
  const owns = (row, id) => marksOf(row)[OURS.indexOf(id)] === hash(row.cells[id])

  const rowId = (id) => `gh-${id}`
  const isOurs = (row) => /^gh-\d+$/.test(String(row.id))

  // ── 接口返回 → 本地结构 ────────────────────────────────────────────────
  /** 星标列表的一项。认不出的返回 null,由调用方当成「返回变了」。 */
  function toStar(x) {
    const r = isObj(x) && isObj(x.repo) ? x.repo : x
    if (!isObj(r) || !Number.isInteger(r.id) || !str(r.full_name)) return null
    return { id: r.id, name: r.full_name, desc: line(r.description), lang: str(r.language), stars: Number.isFinite(r.stargazers_count) ? r.stargazers_count : undefined, at: /^\d{4}-\d\d-\d\d/.test(str(x.starred_at)) ? x.starred_at : '', url: str(r.html_url) || `https://github.com/${r.full_name}`, priv: r.private !== false }
  }
  const day = (iso) => { const d = new Date(iso); return iso && !Number.isNaN(+d) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : undefined }
  /** 各列该填什么。undefined = GitHub 没给,原来的值留着;null = 明确没有,清空。 */
  const cellsOf = (s, lang) => ({ title: s.name, desc: s.desc || null, lang: s.lang || null, stars: s.stars, at: day(s.at), state: WORDS[lang].on, url: s.url })

  const WHY = ['review', 'assign', 'mine']
  /** 搜索结果的一项 → 列表的一行。 */
  function toItem(x, why) {
    const repo = (/\/repos\/([^/]+\/[^/]+)$/.exec(str(isObj(x) ? x.repository_url : '')) || [])[1]
    if (!repo || !Number.isInteger(x.number)) return null
    return { key: `${repo}#${x.number}`, repo, n: x.number, kind: isObj(x.pull_request) ? 'pr' : 'issue', why, t: line(x.title), who: str(isObj(x.user) ? x.user.login : ''), at: str(x.updated_at), c: Number.isInteger(x.comments) ? x.comments : 0, draft: x.draft === true, url: str(x.html_url) }
  }
  /** 同一条符合几类时只留第一类。 */
  function mergeItems(lists) { const seen = new Set(); return lists.flat().filter((i) => !seen.has(i.key) && seen.add(i.key)) }
  /** 几枚 Token 查到的合成一份:按类排,类里新的在前;同一条两枚都看得到时留前面那枚的。 */
  const combine = (parts) => mergeItems(WHY.map((why) => parts.flat().filter((i) => i.why === why).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))))

  /** 每个人最后一次有结论的评审;只留言的不算。 */
  function reviewers(pull, reviews) {
    const last = new Map()
    for (const r of Array.isArray(reviews) ? reviews : []) {
      const who = str(isObj(r) && isObj(r.user) ? r.user.login : '')
      if (who && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) last.set(who, r.state)
    }
    const waiting = [...(Array.isArray(pull.requested_reviewers) ? pull.requested_reviewers.map((u) => str(u && u.login)) : []), ...(Array.isArray(pull.requested_teams) ? pull.requested_teams.map((u) => str(u && u.name)) : [])].filter(Boolean)
    const pick = (s) => [...last].filter(([who, v]) => v === s && !waiting.includes(who)).map(([who]) => who)
    return { ok: pick('APPROVED'), no: pick('CHANGES_REQUESTED'), waiting }
  }

  // ── 表 ──────────────────────────────────────────────────────────────────
  function newRow(star, cols, lang) {
    const cells = {}, want = cellsOf(star, lang)
    for (const id of OURS) if (cols.get(id) === COL_TYPES[id] && !blank(want[id])) cells[id] = want[id]
    cells[MARK] = OURS.map((id) => hash(cells[id])).join('.')
    return { id: rowId(star.id), cells }
  }
  const typesOf = (db) => new Map(db.columns.map((c) => [c.id, c.type]))
  const newestFirst = (stars) => [...stars].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
  function newTable(stars, lang) {
    const w = WORDS[lang]
    const columns = Object.keys(COL_TYPES).map((id) => ({ id, name: w.cols[id], type: COL_TYPES[id], ...(id === 'state' ? { options: [w.on, w.off] } : id === 'lang' ? { options: [...new Set(stars.map((s) => s.lang).filter(Boolean))] } : id === 'tags' ? { options: [] } : {}) }))
    const cols = new Map(columns.map((c) => [c.id, c.type]))
    return { version: 3, name: w.file, columns, rows: newestFirst(stars).map((s) => newRow(s, cols, lang)), views: [{ id: 'all', name: w.table, type: 'table', hidden: ['url'] }, { id: 'lang', name: w.board, type: 'kanban', groupBy: 'lang' }] }
  }

  /**
   * 写表的回调:纯函数,没有改动返回 null。
   * plan = { stars, add:Set<id>(允许新建的), gone:Set<id>(确认取消了的), skip:Set<id>(私有、不许写的) }
   */
  function applyStars(db, plan, lang) {
    const w = WORDS[lang], cols = typesOf(db), have = new Set(db.rows.map((r) => String(r.id)))
    let changed = false
    const byId = new Map(plan.stars.filter((s) => !plan.skip.has(s.id)).map((s) => [rowId(s.id), s]))
    const gone = new Set([...plan.gone].map(rowId))
    const rows = db.rows.map((row) => {
      const star = byId.get(String(row.id))
      const want = star ? cellsOf(star, lang) : gone.has(String(row.id)) ? { state: w.off } : null
      if (!want) return row
      const cells = { ...row.cells }, marks = marksOf(row)
      let touched = false
      for (const [id, v] of Object.entries(want)) {
        if (v === undefined || cols.get(id) !== COL_TYPES[id] || !owns(row, id) || same(cells[id], v)) continue
        if (v === null) delete cells[id]; else cells[id] = v
        marks[OURS.indexOf(id)] = hash(cells[id])
        touched = true
      }
      if (!touched) return row
      changed = true
      return { ...row, cells: { ...cells, [MARK]: marks.join('.') } }
    })
    const added = newestFirst(plan.stars.filter((s) => plan.add.has(s.id) && !plan.skip.has(s.id) && !have.has(rowId(s.id)))).map((s) => newRow(s, cols, lang))
    if (!changed && !added.length) return null
    // 单选列里没有的选项补上,已有的顺序和用户加的都不动
    const used = { lang: new Set(), state: new Set() }
    for (const r of [...added, ...rows]) if (isOurs(r)) for (const id of Object.keys(used)) if (typeof r.cells[id] === 'string') used[id].add(r.cells[id])
    const columns = db.columns.map((c) => {
      const more = used[c.id] && c.type === 'select' ? [...used[c.id]].filter((v) => !(c.options || []).includes(v)) : []
      return more.length ? { ...c, options: [...(c.options || []), ...more] } : c
    })
    return { ...db, columns, rows: [...added, ...rows] }
  }
  /** 表里还标着「收藏中」、这次却没取到的。private 的看不见不等于取消,不算。 */
  const absent = (db, ids, seen, lang) => db.rows.filter((r) => isOurs(r) && !ids.has(Number(r.id.slice(3))) && seen[r.id.slice(3)] !== 2 && r.cells.state !== WORDS[lang].off && owns(r, 'state')).map((r) => Number(r.id.slice(3)))

  function parseTable(text) {
    let d
    try { d = JSON.parse(text) } catch { throw fail('corrupt') }
    if (!isObj(d) || !Array.isArray(d.columns) || !Array.isArray(d.rows) || !d.rows.every((r) => isObj(r) && isObj(r.cells))) throw fail('corrupt')
    return d
  }
  /** 是不是这个插件建的表。行被删空了,就看插件的列还在不在。 */
  const isStars = (d) => { const cols = typesOf(d); return cols.has('title') && d.rows.some((r) => isOurs(r) && typeof r.cells[MARK] === 'string') || OURS.every((id) => cols.get(id) === COL_TYPES[id]) }
  const tableLang = (d, fallback) => { const s = d.rows.map((r) => r.cells.state); return Object.keys(WORDS).find((l) => s.includes(WORDS[l].on) || s.includes(WORDS[l].off)) || fallback }

  // ── 本机记录 ────────────────────────────────────────────────────────────
  // { v:1, accounts: { <用户编号>: { login, dbPath, lang, creating?, seen: { <仓库编号>: 1 公开 | 2 私有 } } } }
  /** null = 从没存过。存过但读不懂一律抛错,不当成空。 */
  function parseLedger(text) {
    if (text === null) return { v: 1, accounts: {} }
    let l
    try { l = JSON.parse(text) } catch { throw fail('ledger') }
    const ok = isObj(l) && l.v === 1 && isObj(l.accounts) && Object.values(l.accounts).every((a) => isObj(a) && /\.db$/i.test(str(a.dbPath)) && Object.hasOwn(WORDS, a.lang) && isObj(a.seen) && Object.entries(a.seen).every(([id, v]) => /^\d+$/.test(id) && (v === 1 || v === 2)))
    if (!ok) throw fail('ledger')
    return l
  }

  // ── 请求 ────────────────────────────────────────────────────────────────
  /** 同一时刻最多放 max 个请求出去,其余排队。宿主每个插件最多 8 个在飞,多出来的当场拒绝。 */
  function throttle(request, max) {
    const queue = []
    let flying = 0
    const next = () => { flying--; const go = queue.shift(); if (go) go() }
    return async (url, init) => {
      if (flying >= max) await new Promise((r) => queue.push(r))
      flying++
      try { return await request(url, init) } finally { next() }
    }
  }
  /** 被限流时到几点能再查(毫秒)。不是限流返回 0。 */
  function limitedUntil(status, headers, message, now) {
    if (status !== 403 && status !== 429) return 0
    const after = Number(headers['retry-after'])
    if (headers['retry-after'] && Number.isFinite(after) && after >= 0) return now + Math.max(1, after) * 1000
    if (headers['x-ratelimit-remaining'] === '0') { const at = Number(headers['x-ratelimit-reset']) * 1000; return at > now ? at + 1000 : now + 60_000 }
    return status === 429 || /rate limit/i.test(message) ? now + 60_000 : 0
  }
  const RETRY = [2000, 6000]
  /**
   * 发一个 GET。网络错误和 5xx 各重试两次;401、限流、无权限、找不到分别抛 auth / limit / denied / absent。
   * api 只用作报错里的名字。gate = { get, set }:限流截止时间,没到点就不发请求。
   */
  function client(request, token, { sleep, now, alive = () => {}, gate, onHead = () => {} }) {
    return async function get(api, path, accept = 'application/vnd.github+json') {
      for (let tryNo = 0; ; tryNo++) {
        alive()
        const until = gate.get()
        if (until > now()) throw fail('limit', '', { until })
        let err
        try {
          const res = await request(API + path, { method: 'GET', timeoutMs: 30_000, headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' } })
          alive()
          const headers = res.headers || {}
          let data, readable = true
          try { data = res.json() } catch { readable = false }
          if (res.status === 200) {
            if (!readable) throw fail('reply', api)
            onHead(headers)
            return { data, headers }
          }
          const stop = limitedUntil(res.status, headers, str(isObj(data) ? data.message : ''), now())
          if (stop) { gate.set(stop); throw fail('limit', '', { until: stop }) }
          if (res.status === 401) throw fail('auth')
          if (res.status === 403) throw fail('denied', api)
          if (res.status === 404 || res.status === 410) throw fail('absent', api)
          if (res.status >= 500) throw Object.assign(fail('busy', `HTTP ${res.status}`), { again: true })
          throw fail('api', `${api} HTTP ${res.status}`)
        } catch (e) {
          if (e && e.code && !String(e.code).startsWith('net_')) err = e
          else {
            const why = (/\b(ERR_[A-Z_]+|E[A-Z]{4,})\b/.exec(String((e && e.message) || '')) || [])[1]
            err = Object.assign(fail('offline', why || String((e && e.code) || 'error')), { again: true })
          }
        }
        if (!err.again || tryNo >= RETRY.length) throw err
        await sleep(RETRY[tryNo])
      }
    }
  }
  const hasNext = (headers) => /<[^>]+>;\s*rel="next"/.test(str(headers.link))

  /** 验 Token 并取账号。 */
  async function whoami(get) {
    const { data, headers } = await get('user', '/user')
    if (!isObj(data) || !Number.isInteger(data.id) || !str(data.login)) throw fail('reply', 'user')
    const scopes = str(headers['x-oauth-scopes']).split(',').map((s) => s.trim())
    const exp = Date.parse(str(headers['github-authentication-token-expiration']).replace(' UTC', 'Z').replace(' ', 'T'))
    return { uid: String(data.id), login: data.login, writes: scopes.some((s) => ['repo', 'public_repo'].includes(s)), exp: Number.isFinite(exp) ? exp : 0 }
  }
  /** 全部星标。从最早收藏的翻起:途中新加的排在末尾,不会把后面的挤到已经翻过的页。 */
  async function fetchStars(get, onPage = () => {}) {
    const out = new Map()
    for (let page = 1; ; page++) {
      const { data, headers } = await get('starred', `/user/starred?per_page=100&page=${page}&sort=created&direction=asc`, 'application/vnd.github.star+json')
      if (!Array.isArray(data)) throw fail('reply', 'starred')
      for (const x of data) { const s = toStar(x); if (!s) throw fail('reply', 'starred'); out.set(s.id, s) }
      onPage(out.size)
      if (!hasNext(headers) && data.length < 100) return out // 满 100 个却没说有下一页,再翻一页确认
      if (!data.length || page >= 500) throw fail('reply', 'starred') // 还说有下一页,却翻不动
    }
  }
  /** 等我处理的。org 不为空就只查这个组织的。whole=false:GitHub 说这次没查全。more = 每类里没列出来的条数。 */
  async function fetchInbox(get, login, org = '') {
    const at = org ? ` org:${org}` : ''
    const q = { review: `is:open is:pr archived:false review-requested:${login}${at}`, assign: `is:open archived:false assignee:${login}${at}`, mine: `is:open archived:false author:${login}${at}` }
    const got = await Promise.all(WHY.map(async (why) => {
      const { data } = await get('search', `/search/issues?q=${encodeURIComponent(q[why])}&sort=updated&order=desc&per_page=100`)
      if (!isObj(data) || !Array.isArray(data.items)) throw fail('reply', 'search')
      const list = data.items.map((x) => toItem(x, why))
      if (list.includes(null)) throw fail('reply', 'search')
      return { list, whole: data.incomplete_results !== true, more: Math.max(0, (Number(data.total_count) || 0) - list.length) }
    }))
    return { items: mergeItems(got.map((g) => g.list)), whole: got.every((g) => g.whole), more: got.reduce((n, g) => n + g.more, 0) }
  }
  // ── 组织的 Token ────────────────────────────────────────────────────────
  // 一枚细粒度 Token 只管一个账号或一个组织,所以组织的私有仓库各要一枚。
  // 搜索接口每分钟最多 30 次,一枚查 3 次,所以连主 Token 最多 9 枚。重查和连点刷新仍可能超,超了按限流等
  const MAX_ORGS = 8
  /** 存着的组织 Token。没存过是空的;读不懂就抛错,免得当成空的写回去。 */
  function parseOrgs(text) {
    if (text === null || text === undefined) return []
    let d
    try { d = JSON.parse(text) } catch { throw fail('orgs') }
    const num = (v) => /^\d+$/.test(str(v))
    if (!isObj(d) || d.v !== 1 || !Array.isArray(d.list) || !d.list.every((o) => isObj(o) && num(o.id) && num(o.uid) && str(o.login) && str(o.token))) throw fail('orgs')
    return d.list
  }
  /** 用户填的组织名,也认整条网址。不像组织名就是 ''。 */
  function orgName(v) {
    const s = str(v).trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/^orgs\//i, '').replace(/^@/, '').split(/[/?#]/)[0]
    return /^[a-z\d][a-z\d-]{0,38}$/i.test(s) ? s : ''
  }
  async function fetchOrg(get, name) {
    let data
    try { data = (await get('org', `/orgs/${encodeURIComponent(name)}`)).data } catch (e) { throw e.code === 'absent' ? fail('org_none', '', { who: name }) : e }
    if (!isObj(data) || !Number.isInteger(data.id) || !str(data.login)) throw fail('reply', 'org')
    return { id: String(data.id), login: data.login }
  }
  /** 看不看得到这个组织的私有仓库。等管理员批准的 Token 不报错,只是看不到。 */
  async function seesPrivate(get, login) {
    try {
      const { data } = await get('org_repos', `/orgs/${encodeURIComponent(login)}/repos?type=private&per_page=1`)
      return Array.isArray(data) && data.length > 0
    } catch (e) { if (['denied', 'absent'].includes(e.code)) return false; throw e }
  }
  /** 一条的详情。PR 本身读不到(没权限)时退回只有说明和评论的版本。 */
  async function fetchDetail(get, item) {
    const base = `/repos/${item.repo.split('/').map(encodeURIComponent).join('/')}`
    const comments = async (count) => {
      if (!count) return []
      const { data } = await get('comments', `${base}/issues/${item.n}/comments?per_page=10&page=${Math.ceil(count / 10)}`)
      return (Array.isArray(data) ? data : []).filter(isObj).slice(-5).map((c) => ({ who: str(isObj(c.user) ? c.user.login : ''), at: str(c.created_at), body: str(c.body) }))
    }
    const soft = (p) => p.catch((e) => { if (['auth', 'limit', 'stopped'].includes(e.code)) throw e; return null })
    if (item.kind === 'pr') {
      const pull = await soft(get('pull', `${base}/pulls/${item.n}`))
      if (pull && isObj(pull.data)) {
        const p = pull.data
        const [reviews, list] = await Promise.all([soft(get('reviews', `${base}/pulls/${item.n}/reviews?per_page=100`)), soft(comments(Number(p.comments) || 0))])
        return { title: line(p.title), body: str(p.body), who: str(isObj(p.user) ? p.user.login : ''), state: p.merged_at ? 'merged' : p.state === 'closed' ? 'closed' : p.draft ? 'draft' : 'open', from: str(p.head && p.head.ref), to: str(p.base && p.base.ref), files: p.changed_files, plus: p.additions, minus: p.deletions, reviews: reviews ? reviewers(p, reviews.data) : null, comments: list }
      }
    }
    const { data: i } = await get('issue', `${base}/issues/${item.n}`)
    if (!isObj(i)) throw fail('reply', 'issue')
    return { title: line(i.title), body: str(i.body), who: str(isObj(i.user) ? i.user.login : ''), state: i.state === 'closed' ? 'closed' : 'open', labels: (Array.isArray(i.labels) ? i.labels : []).map((l) => str(isObj(l) ? l.name : l)).filter(Boolean), partial: item.kind === 'pr', comments: await soft(comments(Number(i.comments) || 0)) }
  }
  /** GitHub 正文里给模板用的注释不显示;太长的截断。 */
  const tidy = (md) => { const s = md.replace(/<!--[\s\S]*?-->/g, '').trim(); return s.length > 20_000 ? `${s.slice(0, 20_000)}\n\n…` : s }

  /** 预填的新建页。组织的 Token 不能要「星标」:那是账号权限,只有归自己的 Token 才有。 */
  const newTokenUrl = (priv, org = '') => `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: `Forsion ${org}`.trim().slice(0, 40), description: 'Read-only, for the GitHub plugin in Forsion', ...(org ? { target_name: org } : { starring: 'read' }), expires_in: '90', ...(priv || org ? { issues: 'read', pull_requests: 'read' } : {}) })}`

  return { WORDS, COL_TYPES, OURS, MARK, WHY, fail, hash, same, owns, rowId, toStar, toItem, mergeItems, combine, MAX_ORGS, parseOrgs, orgName, fetchOrg, seesPrivate, reviewers, cellsOf, newTable, applyStars, absent, parseTable, isStars, tableLang, parseLedger, throttle, limitedUntil, client, hasNext, whoami, fetchStars, fetchInbox, fetchDetail, tidy, newTokenUrl, day }
})()
/* @@HOST */

const TEXT = {
  zh: {
    title: 'GitHub', inbox: '等我处理的', stars: '星标', cmdSync: 'GitHub：立即同步', cmdOpen: 'GitHub：打开星标收藏表', cmdInbox: 'GitHub：等我处理的',
    connect: '连接', scopeRow: '要看哪些仓库', scopePub: '只看公开的', scopePriv: '加上私有的', scopePubD: '权限：只有「星标，只读」一项。公开仓库的 Issue 和 PR 不用另外给权限。', scopePrivD: '权限：星标、Issue、PR、基本信息，全部只读。私有仓库要在 GitHub 那一页自己勾选。',
    getRow: '1. 新建 Token', getDesc: '打开 GitHub 的新建页，名称、期限和权限已经填好。拉到底点「Generate token」，复制回来。', getBtn: '去 GitHub 新建', tokenRow: '2. 粘贴 Token', tokenDesc: '只存在这台电脑的系统加密存储里，不进智库。', tokenPh: 'github_pat_…', save: '连接',
    whyT: '和账户中心绑定的 GitHub 不是一回事', whyRow: '为什么要另外填一枚', whyDesc: '账户中心绑定的那个能推送代码，只给 Forsion 自己推拉项目用。插件用这枚只读的，两边互不影响。',
    who: '已连接 @{login}', whoD: 'Token 存在这台电脑的系统加密存储里，插件只读。', whoExp: 'Token {at} 到期。', whoWrites: '这枚 Token 能改代码，建议换成只读的。插件不会用它写任何东西。', change: '换一枚', cancel: '先不换', disconnect: '断开', disconnectQ: '断开 GitHub?', disconnectM: '删掉存着的 Token（组织的也一起删）和上次查到的列表，不再同步。收藏表和里面的笔记都留着。',
    orgs: '公司组织的私有仓库', orgAddRow: '加一个组织', orgAddD: '一枚 Token 只管一个账号或一个组织，所以每个组织要另填一枚。只取等你处理的 Issue 和 PR；组织私有仓库的星标，GitHub 不让这种 Token 读。', orgAddBtn: '添加', orgFull: '最多加 {n} 个组织。',
    orgNameRow: '1. 组织名', orgNameD: 'GitHub 网址里的那一段。比如 github.com/acme-lab，就填 acme-lab。', orgGetRow: '2. 新建 Token', orgGetD: '打开 GitHub 的新建页，组织、期限和权限已经填好。在那一页勾选要看的仓库，再点「Generate token」，复制回来。', orgTokenRow: '3. 粘贴 Token', orgTokenRow2: '2. 粘贴 Token', orgGetRow2: '1. 新建 Token',
    orgSees: '看得到私有仓库。', orgBlind: '还看不到私有仓库。可能在等组织管理员批准，也可能没勾选仓库，或者选错了组织。批准后不用重填。', orgDrop: '移除', orgDropQ: '移除 {who}?', orgDropM: '删掉这个组织的 Token，不再列出它的私有条目。', orgCancel: '取消', orgSwitched: '换了账号，原来那个账号的组织 Token 已经删掉。',
    orgAuthT: 'GitHub 不认 {who} 的 Token 了', orgErrT: '{who} 的这次没有查到', orgShown: '它的条目还是{at}查到的，其余的都是新的。', orgNever: '其余的都是新的。', orgExpT: '{who} 的 Token 快到期了',
    sync: '星标', syncRow: '收藏表', syncBtn: '立即同步', openBtn: '打开', auto: '每天一次，也可以现在同步。', privRow: '把私有仓库也写进收藏表', privDesc: '收藏表在智库里，会跟着云同步和共享走。',
    checking: '正在连接…', never: '还没有同步过。', last: '{n} 个仓库，{at} 同步。', lastAdded: '{n} 个仓库，{at} 同步，新增 {added} 个。', running: '正在同步…', reading: '正在读取星标，已有 {n} 个…', empty: '你在 GitHub 上还没有星标。', adopted: '已接上这张表。有 {n} 个星标不在里面，当作你删掉的，没有补。',
    missT: '找不到收藏表', missFound: '「{was}」不在了，在「{now}」找到了同一张。', missNone: '「{was}」不在了，可能被挪走、改名或删掉了。放回原处再同步，或者重新建一张。', useFound: '用找到的这张', alsoFound: '也是这个插件建的表。', recreate: '重新建一张', recreateQ: '重新建一张收藏表?', recreateM: '会从 GitHub 重新取全部星标。旧表里的标签和笔记不会带过来。',
    adoptT: '发现一张已有的收藏表', adoptD: '「{now}」是这个插件建的，但这台电脑上没有它的同步记录。接上以后只添加新的星标，现在缺的当作你删掉的，不补。', adopt: '接上这张', fresh: '另建一张', freshQ: '另建一张收藏表?', freshM: '已有的那张不动，也不再更新。',
    ask: 'GitHub 收藏表需要你确认一下', goto: '去看看', failT: 'GitHub 星标没有同步成功',
    startT: '还没有连接 GitHub', startD: '连接后，星标会变成一张能加标签和笔记的表，等你处理的 Issue 和 PR 会列在这里。只读，不会改动 GitHub。', startBtn: '去连接', noVault: '智库还没打开', noVaultD: '收藏表放在智库里。先打开一篇笔记。', firstT: '还没有收藏表', firstD: '第一次同步会取回你的全部星标。', openIt: '打开收藏表', failS: '没有同步成功',
    all: '全部', refresh: '立即刷新', review: '请我评审', assign: '指派给我', mine: '我开的', draft: '草稿', comments: '{n} 条评论', checked: '{at}查过。', scopeNote: '只列这枚 Token 看得到的仓库。公司组织的私有仓库要在设置里另加。', scopeOrgs: '公开仓库里的都列，私有仓库只列 Token 给了权限的。', more: '每类只列最近更新的 100 条，最多还有 {n} 条没列。', none: '现在没有等你处理的', noneD: '请你评审、指派给你和你开的 Issue、PR 都会列在这里。', noneKind: '这一类现在没有。', loading: '正在查…', shown: '下面是{at}查到的。',
    now: '刚刚', min: '{n} 分钟前', hour: '{n} 小时前', yest: '昨天', days: '{n} 天前', updated: '{at}更新',
    authT: 'GitHub 不认这枚 Token 了', authD: '可能到期了，也可能在 GitHub 上被删了。{shown}收藏表没有动。', swap: '换一枚 Token', limitT: 'GitHub 要求先等一等', limitD: '{until} 以后自动再查，不用你做什么。{shown}', offT: '连不上 GitHub', offD: '检查一下网络。{shown}', incT: 'GitHub 这次没查全', incD: '一会儿会自动再查。{shown}', errT: '这次没有查到', retry: '再试一次', expT: 'Token 快到期了', expD: '{at} 到期，到期后就查不到了。', secretT: '读不到存着的 Token',
    open: '在 GitHub 打开', copy: '复制链接', copied: '已复制链接', author: '作者', branch: '分支', change2: '改动', filesN: '{n} 个文件，+{a} −{b}', reviewK: '评审', okBy: '{who} 已批准', noBy: '{who} 要求修改', waitFor: '还等 {who}', you: '你', noReview: '还没有人评审', checks: '检查', checksD: '这里看不到，去 GitHub 看', labels: '标签', latest: '最近的评论', noBody: '没有写说明。', partial: '这枚 Token 读不到分支和评审，只显示说明和评论。', noComments: '评论没有读到。', gone: '找不到，可能是这枚 Token 没有权限，也可能已经删掉了。',
    s_open: '开着', s_openpr: '待合并', s_draft: '草稿', s_closed: '已关闭', s_merged: '已合并', sep: '、', pull: 'PR', issue: 'Issue',
    'e.no_key': '还没有连接。先填 Token。', 'e.auth': 'GitHub 不认这枚 Token，可能到期了或者填错了。请换一枚。', 'e.offline': '连不上 GitHub，检查一下网络（{d}）。', 'e.busy': 'GitHub 现在忙，晚点会再试（{d}）。', 'e.limit': 'GitHub 要求先等一等，过一会儿会自动再试。', 'e.denied': '这枚 Token 没有权限（{d}）。在 GitHub 上给它加上「Starring」只读，或者换一枚。', 'e.absent': 'GitHub 说找不到（{d}）。', 'e.api': 'GitHub 返回了错误（{d}）。', 'e.reply': 'GitHub 返回的内容认不出来（{d}），接口可能改了。', 'e.incomplete': 'GitHub 这次没查全。',
    'e.secret': '系统的加密存储现在读不了，Token 还在。解锁钥匙串后再试。', 'e.secret_save': '系统的加密存储现在用不了，Token 没有保存。', 'e.ledger': '同步记录读不出来。为了不把你删掉的又加回来，这次没有写任何东西。', 'e.corrupt': '收藏表读不出来，这次没有写任何东西。', 'e.write': '收藏表没有写进去，下次再试。', 'e.vault': '智库还没打开。先打开一篇笔记，再点同步。', 'e.unsupported': '同步要在桌面版 Forsion 的本机智库里做。', 'e.nostars': 'GitHub 说一个星标也没有，可能是 Token 少了「Starring」权限。收藏表没有动。', 'e.other': '出了点问题（{d}）。',
    'e.org_denied': '这枚 Token 没有权限，或者组织改了名。', 'e.org_name': '先填组织名，只能有字母、数字和短横线。', 'e.org_none': 'GitHub 上找不到组织「{who}」，检查一下拼写。自己的账号不用在这里加。', 'e.org_other': '这枚 Token 是 @{who} 的，和已连接的不是同一个账号。', 'e.orgs': '存着的组织 Token 读不出来。先断开，再重新连接。',
  },
  en: {
    title: 'GitHub', inbox: 'Waiting on me', stars: 'Stars', cmdSync: 'GitHub: Sync now', cmdOpen: 'GitHub: Open stars table', cmdInbox: 'GitHub: Waiting on me',
    connect: 'Connection', scopeRow: 'Repositories to read', scopePub: 'Public only', scopePriv: 'Add private', scopePubD: 'Permission: Starring, read-only. Issues and pull requests in public repositories need nothing else.', scopePrivD: 'Permissions: Starring, Issues, Pull requests and Metadata, all read-only. Pick the private repositories yourself on the GitHub page.',
    getRow: '1. Create a token', getDesc: 'Opens GitHub\'s new-token page with the name, expiry and permissions filled in. Scroll down, choose "Generate token", and copy it.', getBtn: 'Create on GitHub', tokenRow: '2. Paste the token', tokenDesc: 'Kept only in this computer\'s encrypted storage, not in your vault.', tokenPh: 'github_pat_…', save: 'Connect',
    whyT: 'Not the GitHub account linked in the account center', whyRow: 'Why a separate token', whyDesc: 'The account linked in the account center can push code and is only used for your projects. This plugin uses a read-only token. They don\'t affect each other.',
    who: 'Connected as @{login}', whoD: 'The token is in this computer\'s encrypted storage. The plugin only reads.', whoExp: 'The token expires on {at}.', whoWrites: 'This token can change code. A read-only one is safer. The plugin never writes with it.', change: 'Replace', cancel: 'Keep it', disconnect: 'Disconnect', disconnectQ: 'Disconnect GitHub?', disconnectM: 'Removes the saved tokens, including those for organizations, and the last list, and stops syncing. Your stars table and its notes stay.',
    orgs: 'Private company repositories', orgAddRow: 'Add an organization', orgAddD: 'A token covers one account or one organization, so each organization needs its own. Only issues and pull requests waiting on you are read. GitHub does not let these tokens read stars.', orgAddBtn: 'Add', orgFull: 'Up to {n} organizations.',
    orgNameRow: '1. Organization', orgNameD: 'The part in its GitHub address. For github.com/acme-lab, enter acme-lab.', orgGetRow: '2. Create a token', orgGetD: 'Opens GitHub\'s new-token page with the organization, expiry and permissions filled in. Pick the repositories there, choose "Generate token", and copy it.', orgTokenRow: '3. Paste the token', orgTokenRow2: '2. Paste the token', orgGetRow2: '1. Create a token',
    orgSees: 'Private repositories are visible.', orgBlind: 'No private repositories visible yet. An organization admin may still need to approve the token, no repositories were picked, or it belongs to another organization. Once approved, nothing needs to be entered again.', orgDrop: 'Remove', orgDropQ: 'Remove {who}?', orgDropM: 'Deletes this organization\'s token. Its private items are no longer listed.', orgCancel: 'Cancel', orgSwitched: 'You switched accounts. Organization tokens of the previous account were deleted.',
    orgAuthT: 'GitHub no longer accepts the token for {who}', orgErrT: '{who} could not be checked', orgShown: 'Its items are from {at}. Everything else is current.', orgNever: 'Everything else is current.', orgExpT: 'The token for {who} expires soon',
    sync: 'Stars', syncRow: 'Stars table', syncBtn: 'Sync now', openBtn: 'Open', auto: 'Once a day, or now.', privRow: 'Also put private repositories in the table', privDesc: 'The table is in your vault, so it goes wherever the vault is synced or shared.',
    checking: 'Connecting…', never: 'Not synced yet.', last: '{n} repositories, synced {at}.', lastAdded: '{n} repositories, synced {at}, {added} added.', running: 'Syncing…', reading: 'Reading stars, {n} so far…', empty: 'You have no stars on GitHub yet.', adopted: 'Connected to this table. {n} stars are not in it. They count as deleted by you and were not added.',
    missT: 'Stars table not found', missFound: '"{was}" is gone. The same table is at "{now}".', missNone: '"{was}" is gone. It may have been moved, renamed or deleted. Put it back and sync again, or create a new one.', useFound: 'Use the one found', alsoFound: 'Also created by this plugin.', recreate: 'Create a new one', recreateQ: 'Create a new stars table?', recreateM: 'All stars are fetched from GitHub again. Tags and notes in the old table are not carried over.',
    adoptT: 'Found an existing stars table', adoptD: '"{now}" was made by this plugin, but this computer has no sync record for it. Once connected, only new stars are added. Ones missing now count as deleted by you.', adopt: 'Use this one', fresh: 'Create another', freshQ: 'Create another stars table?', freshM: 'The existing one stays as it is and is no longer updated.',
    ask: 'Your GitHub stars table needs a decision', goto: 'Open settings', failT: 'GitHub stars did not sync',
    startT: 'GitHub is not connected yet', startD: 'Once connected, your stars become a table you can tag and annotate, and the issues and pull requests waiting on you are listed here. Read-only: nothing changes on GitHub.', startBtn: 'Connect', noVault: 'No vault is open', noVaultD: 'The stars table lives in your vault. Open a note first.', firstT: 'No stars table yet', firstD: 'The first sync fetches all your stars.', openIt: 'Open stars table', failS: 'Sync did not finish',
    all: 'All', refresh: 'Refresh', review: 'Review requested', assign: 'Assigned to me', mine: 'Opened by me', draft: 'Draft', comments: '{n} comments', checked: 'Checked {at}. ', scopeNote: 'Only repositories this token can see. Add private company repositories in settings.', scopeOrgs: 'Covers public repositories, plus the private ones your tokens can read.', more: 'Only the 100 most recently updated per group are listed. Up to {n} more are not.', none: 'Nothing is waiting on you', noneD: 'Review requests, assignments, and the issues and pull requests you opened are listed here.', noneKind: 'Nothing of this kind right now.', loading: 'Checking…', shown: 'Below is what was found {at}. ',
    now: 'just now', min: '{n} min ago', hour: '{n} h ago', yest: 'yesterday', days: '{n} days ago', updated: 'Updated {at}',
    authT: 'GitHub no longer accepts this token', authD: 'It may have expired or been deleted on GitHub. {shown}Your stars table is untouched.', swap: 'Replace token', limitT: 'GitHub asked us to wait', limitD: 'Forsion checks again after {until}. Nothing to do. {shown}', offT: 'Can\'t reach GitHub', offD: 'Check your network. {shown}', incT: 'GitHub returned partial results', incD: 'Forsion checks again shortly. {shown}', errT: 'This check did not work', retry: 'Try again', expT: 'Your token expires soon', expD: 'It expires on {at}. After that nothing can be read.', secretT: 'Can\'t read the saved token',
    open: 'Open on GitHub', copy: 'Copy link', copied: 'Link copied', author: 'Author', branch: 'Branch', change2: 'Changes', filesN: '{n} files, +{a} −{b}', reviewK: 'Review', okBy: 'approved by {who}', noBy: 'changes requested by {who}', waitFor: 'waiting for {who}', you: 'you', noReview: 'no reviews yet', checks: 'Checks', checksD: 'Not visible here, see GitHub', labels: 'Labels', latest: 'Latest comments', noBody: 'No description.', partial: 'This token can\'t read the branch or reviews. Only the description and comments are shown.', noComments: 'Comments could not be read.', gone: 'Not found. This token may lack access, or it was deleted.',
    s_open: 'Open', s_openpr: 'Open', s_draft: 'Draft', s_closed: 'Closed', s_merged: 'Merged', sep: ', ', pull: 'PR', issue: 'Issue',
    'e.no_key': 'Not connected yet. Add a token first.', 'e.auth': 'GitHub rejected this token. It may be expired or mistyped. Use a new one.', 'e.offline': 'Can\'t reach GitHub. Check your network ({d}).', 'e.busy': 'GitHub is busy. Forsion will try again later ({d}).', 'e.limit': 'GitHub asked us to wait. Forsion will try again by itself.', 'e.denied': 'This token lacks permission ({d}). Give it read-only "Starring" on GitHub, or use another one.', 'e.absent': 'GitHub says it was not found ({d}).', 'e.api': 'GitHub returned an error ({d}).', 'e.reply': 'GitHub sent something this plugin can\'t read ({d}). The API may have changed.', 'e.incomplete': 'GitHub returned partial results.',
    'e.secret': 'Encrypted storage can\'t be read right now. Your token is still there. Unlock the keychain and try again.', 'e.secret_save': 'Encrypted storage is not available, so the token was not saved.', 'e.ledger': 'The sync record can\'t be read. Nothing was written, so repositories you deleted don\'t come back.', 'e.corrupt': 'The stars table can\'t be read. Nothing was written.', 'e.write': 'The stars table was not saved. Forsion will try again.', 'e.vault': 'No vault is open. Open a note first, then sync.', 'e.unsupported': 'Syncing needs Forsion on a computer with a local vault.', 'e.nostars': 'GitHub says you have no stars. The token may lack the "Starring" permission. Your stars table is untouched.', 'e.other': 'Something went wrong ({d}).',
    'e.org_denied': 'The token lacks permission, or the organization was renamed.', 'e.org_name': 'Enter the organization first. Letters, digits and hyphens only.', 'e.org_none': 'GitHub has no organization named "{who}". Check the spelling. Your own account does not need to be added here.', 'e.org_other': 'This token belongs to @{who}, not to the connected account.', 'e.orgs': 'The saved organization tokens can\'t be read. Disconnect, then connect again.',
  },
}
const uiLang = () => (ctx.getLocale?.() === 'en' ? 'en' : 'zh')
const t = (key, vars = {}) => (TEXT[uiLang()][key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''))
const both = (key) => ({ zh: TEXT.zh[key], en: TEXT.en[key] })
const errText = (e) => (TEXT.zh[`e.${e.code}`] ? t(`e.${e.code}`, { d: e.detail, who: e.who }) : t('e.other', { d: e.code || '?' }))

/** 组织那一枚没查成的原因。权限的说法和主 Token 不同:它要的是 Issues 和 Pull requests。 */
const orgErr = (b) => (['denied', 'api', 'absent'].includes(b.code) ? t('e.org_denied') : errText(b))

const DAY = 24 * 3600_000, RETRY_EVERY = 3600_000, TICK = 60_000, POLL = 10 * 60_000
const KEY = 'token', ORGS = 'orgs', LEDGER = 'ledger.json', BOX = 'inbox.json'
// 几个窗口(主窗口、设置窗口)各跑一份插件:同步和查询各靠一把锁只跑一次,状态和请求经 localStorage 传。
const RUN_LOCK = 'forsion-github-run', BOX_LOCK = 'forsion-github-inbox', ORG_LOCK = 'forsion-github-orgs'
const LS = Object.fromEntries(['status', 'ask', 'ack', 'tried', 'told', 'cut', 'conn', 'orgs', 'orgcut', 'box', 'priv', 'gate'].map((k) => [k, `plugin.github.${k}`]))

const off = new AbortController()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const readLs = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch { return null } }
const writeLs = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)) } catch { /* 只影响提示 */ } }
const root = () => ctx.app.vaultRoot?.() || null
const vaultTag = () => (root() ? core.hash(root()).slice(0, 8) : '')
const online = () => !!(ctx.net && ctx.secrets && ctx.storage && navigator.locks)
const supported = () => online() && !!(ctx.databases?.mutate && ctx.app.writeFileScoped && ctx.app.listFiles && ctx.app.workFolder) && (ctx.app.vaultKind ?? 'local') === 'local'
// 窗口之间不共用这道闸,所以离宿主的 8 个留出余量
const send = core.throttle((u, i) => ctx.net.request(u, i), 3)
const gate = { get: () => Number(readLs(LS.gate)) || 0, set: (at) => writeLs(LS.gate, at) }
const clientFor = (token, alive) => core.client(send, token, { sleep: wait, now: Date.now, alive, gate })

const views = new Set()
const redraw = () => { for (const v of views) v() }
// 换了智库,上一个智库的结果和待确认项就不作数
const status = () => { const s = readLs(LS.status) || {}; return s.vault && root() && s.vault !== vaultTag() ? {} : s }
function setStatus(patch) { writeLs(LS.status, { ...status(), ...patch, vault: vaultTag() }); redraw() }

async function readToken() {
  let token
  try { token = await ctx.secrets.get(KEY) } catch { throw core.fail('secret') }
  if (!token) throw core.fail('no_key')
  return token
}
/** 断开或换了 Token 之后,之前发出去的请求一律作废。 */
const aliveSince = (began, more = () => true) => () => { if (off.signal.aborted || readLs(LS.cut) >= began || !more()) throw core.fail('stopped') }
const remember = (me) => writeLs(LS.conn, me)

// 组织的 Token 存成一条机密:{ v, list: [{ id, login, uid, token, exp, writes }] },uid 是哪个账号建的。
// 界面用的名单(不含 Token,多一个 seen = 看得到私有仓库)另放 LS.orgs,丢了下次查询会补上。
async function readOrgs() {
  let text
  try { text = await ctx.secrets.get(ORGS) } catch { throw core.fail('secret') }
  return core.parseOrgs(text)
}
const orgs = () => { const conn = readLs(LS.conn), list = readLs(LS.orgs); return conn && Array.isArray(list) ? list.filter((o) => o.uid === conn.uid) : [] }
const showOrgs = (list, seen = {}) => { const had = Object.fromEntries(orgs().map((o) => [o.id, o.seen])); writeLs(LS.orgs, list.map(({ id, login, uid, exp, writes }) => ({ id, login, uid, exp, writes, seen: seen[id] ?? had[id] }))) }
/** 改组织名单。只作废正在查的列表,星标同步不受影响。 */
const editOrgs = (fn, seen) => navigator.locks.request(ORG_LOCK, async () => {
  const list = fn(await readOrgs())
  try { await (list.length ? ctx.secrets.set(ORGS, JSON.stringify({ v: 1, list })) : ctx.secrets.delete(ORGS)) } catch { throw core.fail('secret_save') }
  writeLs(LS.orgcut, Date.now()); showOrgs(list, seen)
  await wait(2) // 让新的查询晚于 orgcut
})

// ── 星标同步 ──────────────────────────────────────────────────────────────
const join = (dir, name) => (dir ? `${dir}/${name}` : name)

/** 库里这个插件建的表。别的账号正用着的不算;和记录里的仓库重合最多的排最前。 */
async function findTables(ledger, uid) {
  const taken = new Set(Object.entries(ledger.accounts).filter(([id]) => id !== uid).map(([, a]) => a.dbPath))
  const seen = ledger.accounts[uid]?.seen || {}, out = []
  for (const p of await ctx.app.listFiles()) {
    if (!/\.db$/i.test(p) || taken.has(p)) continue
    const text = await ctx.app.readFile(p)
    if (!text || !(text.includes('"gh-') || text.includes('"stars"'))) continue
    try { const d = core.parseTable(text); if (core.isStars(d)) out.push({ p, n: d.rows.filter((r) => seen[String(r.id).slice(3)]).length }) } catch { /* 读不懂的表不是候选 */ }
  }
  return out.sort((a, b) => b.n - a.n).map((x) => x.p).slice(0, 5)
}
async function freePath(lang, login) {
  const dir = ctx.app.workFolder(), name = core.WORDS[lang].file
  for (const n of [name, `${name} @${login}`, ...Array.from({ length: 50 }, (_, i) => `${name} ${i + 2}`)]) if ((await ctx.app.readFile(join(dir, `${n}.db`))) === null) return join(dir, `${n}.db`)
  throw core.fail('write')
}
/** 等宿主的表格清单里出现这张表(刚打开智库、刚建好文件时还没有)。 */
function tableReady(path, alive) {
  return new Promise((ok, no) => {
    let done = false, stop = () => {}
    const end = (f, v) => { if (done) return; done = true; clearInterval(beat); clearTimeout(late); setTimeout(() => stop(), 0); f(v) }
    const beat = setInterval(() => { try { alive() } catch (e) { end(no, e) } }, 500)
    const late = setTimeout(() => end(no, core.fail('write')), 20_000)
    stop = ctx.databases.subscribe(({ ready, databases }) => { if (ready && databases.some((d) => d.path === path)) end(ok) }, [path])
  })
}

/** 一次同步。mode:auto / manual / adopt(接上已有的表)/ relink(表挪了地方)/ recreate(另建)。 */
async function sync(mode, arg) {
  const home = root()
  if (!home) throw core.fail('vault')
  const alive = aliveSince(Date.now(), () => root() === home)
  const store = ctx.storage.vault()
  if (!store) throw core.fail('vault')
  const get = clientFor(await readToken(), alive)
  const me = await core.whoami(get)
  alive(); remember(me)

  let text
  try { text = await store.readText(LEDGER) } catch { throw core.fail('ledger') }
  const ledger = core.parseLedger(text)
  const save = async () => { alive(); await store.write(LEDGER, JSON.stringify(ledger)) }
  let acct = mode === 'recreate' ? null : ledger.accounts[me.uid] || null
  let table = null
  if (acct && mode === 'relink') { acct.dbPath = arg; core.parseTable(await ctx.app.readFile(arg)) }
  if (acct) {
    const raw = await ctx.app.readFile(acct.dbPath)
    alive()
    if (raw !== null) table = core.parseTable(raw)
    if (table && !core.isStars(table) && Object.keys(acct.seen).length) table = null // 同一个位置换成了别的表
    if (acct.creating) { if (table) { delete acct.creating; await save() } else acct = null } // 上次停在建表之前:什么都没留下,重新来
    else if (!table) { const [now = '', ...more] = await findTables(ledger, me.uid); throw core.fail('missing', '', { ask: { kind: 'missing', was: acct.dbPath, now, more } }) }
  }
  if (!acct && mode !== 'recreate' && mode !== 'adopt') {
    const [now, ...more] = await findTables(ledger, me.uid)
    if (now) throw core.fail('adopt', '', { ask: { kind: 'adopt', now, more } })
  }
  if (mode === 'adopt') table = core.parseTable(await ctx.app.readFile(arg))
  const lang = acct ? acct.lang : table ? core.tableLang(table, uiLang()) : uiLang()

  const seenNow = (n) => setStatus({ phase: 'running', text: 'reading', n })
  let all = await core.fetchStars(get, seenNow)
  const priv = readLs(LS.priv) === true
  const allowed = () => [...all.values()].filter((s) => priv || !s.priv)
  const note = (into, list) => { for (const s of list) into[s.id] = s.priv ? 2 : 1 }

  if (mode === 'adopt') {
    const have = new Set(table.rows.map((r) => String(r.id)))
    const next = { login: me.login, dbPath: arg, lang, seen: {} }
    note(next.seen, allowed())
    const lost = allowed().filter((s) => !have.has(core.rowId(s.id))).length
    ledger.accounts[me.uid] = next
    await save()
    return { adopted: lost, n: table.rows.length }
  }

  if (!acct) {
    const list = allowed()
    if (!list.length) return { empty: true }
    const path = await freePath(lang, me.login)
    const next = { login: me.login, dbPath: path, lang, creating: true, seen: {} }
    note(next.seen, list)
    ledger.accounts[me.uid] = next
    await save()
    const made = await ctx.app.writeFileScoped(path, JSON.stringify(core.newTable(list, lang), null, 1), home, { create: true })
    if (!made) { // 刚好有人在这里放了同名文件:记录退回原样,免得下次把它当成自己建的
      if (text === null) await store.remove(LEDGER); else await store.write(LEDGER, text)
      throw core.fail('write')
    }
    delete next.creating
    await save()
    return { added: list.length, n: list.length }
  }

  // 有仓库不见了:重取一遍,两遍都没有才算取消。途中取消别的星标会让一页的开头挪走一个
  let gone = core.absent(table, new Set(all.keys()), acct.seen, lang)
  if (gone.length) {
    if (!all.size) throw core.fail('nostars')
    const again = await core.fetchStars(get, seenNow)
    all = new Map([...all, ...again])
    gone = gone.filter((id) => !all.has(id))
  }
  alive()
  const list = allowed()
  const plan = { stars: list, add: new Set(list.filter((s) => !acct.seen[s.id]).map((s) => s.id)), gone: new Set(gone), skip: new Set() }
  const onDisk = async () => { const raw = await ctx.app.readFile(acct.dbPath); alive(); if (raw === null) throw core.fail('write'); return core.parseTable(raw) }
  if (core.applyStars(table, plan, lang)) {
    await tableReady(acct.dbPath, alive)
    alive()
    ctx.databases.mutate(acct.dbPath, (db) => (root() === home ? core.applyStars(db, plan, lang) : null))
    // 宿主过半秒才落盘。新行是一次写进去的:有一行在,就都写进去了,缺的是用户当场删的
    const want = [...plan.add].map(core.rowId)
    for (let i = 0; ; i++) {
      await wait(600)
      const now = await onDisk()
      const have = new Set(now.rows.map((r) => String(r.id)))
      if (want.length ? want.some((id) => have.has(id)) : !core.applyStars(now, plan, lang)) { table = now; break }
      if (i >= 14) throw core.fail('write')
    }
  }
  acct.login = me.login
  note(acct.seen, list)
  await save()
  return { added: plan.add.size, n: table.rows.length }
}

/** 跑一次,把结果写进状态;失败提示一条。同一时刻只有一个窗口在跑。 */
async function run(mode, arg) {
  if (!supported()) { if (mode !== 'auto') setStatus({ phase: 'error', code: 'unsupported', detail: '' }); return }
  const work = async () => {
    if (off.signal.aborted) return
    writeLs(LS.tried, { at: Date.now(), vault: vaultTag() })
    setStatus({ phase: 'running', text: '', ask: null })
    try {
      const r = await sync(mode, arg)
      writeLs(LS.told, null)
      setStatus({ phase: 'ok', code: '', detail: '', at: Date.now(), added: r.added || 0, n: r.n || 0, note: r.empty ? 'empty' : r.adopted ? 'adopted' : '', lost: r.adopted || 0 })
    } catch (e) {
      const code = e && e.code
      if (code === 'stopped' || off.signal.aborted) { setStatus({ phase: 'idle' }); return }
      if (!code) console.error('[github]', e && e.name, e && e.message)
      const err = code ? e : core.fail('other', String((e && e.name) || 'error'))
      setStatus({ phase: e.ask ? 'ask' : 'error', code: err.code, detail: err.detail, ask: e.ask || null })
      if (mode === 'auto' && ['no_key', 'limit', 'offline', 'busy'].includes(code)) return // 会自己好的,不打扰
      if (mode === 'auto' && readLs(LS.told) === `${vaultTag()}/${err.code}`) return // 同一个毛病自动同步只说一次
      writeLs(LS.told, `${vaultTag()}/${err.code}`)
      const act = ctx.app.openSettings ? { action: { label: t('goto'), run: goSettings } } : {}
      ctx.notify?.(e.ask ? t('ask') : errText(err), { level: 'warning', title: e.ask ? undefined : t('failT'), key: 'github', ...act })
    }
  }
  const ran = await navigator.locks.request(RUN_LOCK, { ifAvailable: true }, async (lock) => { if (lock) await work(); return !!lock })
  if (ran || mode === 'auto') return
  // 已经有一次在跑:等它结束。它跑完了就用它的结果;它因为换了 Token 作废了,再跑这一次
  await navigator.locks.request(RUN_LOCK, async () => {
    const began = (readLs(LS.tried) || {}).at || 0
    if (mode === 'manual' && ['ok', 'error', 'ask'].includes(status().phase) && !(readLs(LS.cut) >= began)) return
    await work()
  })
}

// ── 等我处理的 ────────────────────────────────────────────────────────────
// 上次查到的,也存在插件数据文件夹里:{ uid, at, items, more, got, bad }。组织的条目带 src = 组织编号。
// got = 每个组织上次查成的时间;bad = 这次没查成的组织,它们的条目还是上次的
let box = null
let boxErr = null // { code, detail, until }
let boxBusy = false
async function loadBox() {
  let b = box // 读不到就留着手上这份,下次查到会重写
  try { b = JSON.parse((await ctx.storage.readText(BOX)) || 'null') } catch { /* 同上 */ }
  const conn = readLs(LS.conn)
  const mine = new Set(orgs().map((o) => o.id)), keep = (x) => !x || mine.has(x)
  box = b && b.v === 1 && Array.isArray(b.items) && conn && b.uid === conn.uid ? { ...b, items: b.items.filter((i) => keep(i.src)), bad: (b.bad || []).filter((x) => keep(x.id)) } : null
}
/** 查一枚 Token 看得到的。没查全就过一会儿再查一次。 */
async function look(get, login, org) {
  const r = await core.fetchInbox(get, login, org)
  if (r.whole) return r
  await wait(3000)
  return core.fetchInbox(get, login, org)
}
/** 逐个查组织。一个没查成只影响它自己:留着它上次的条目,记进 bad。 */
async function lookOrgs(list, me, alive) {
  const out = { parts: [], more: 0, got: {}, bad: [], seen: {} }
  for (const o of list) {
    const before = box ? box.items.filter((i) => i.src === o.id) : [], at = (box && box.got && box.got[o.id]) || 0
    try {
      const get = clientFor(o.token, alive), r = await look(get, me.login, o.login)
      if (!r.whole) throw core.fail('incomplete')
      out.parts.push(r.items.map((i) => ({ ...i, src: o.id }))); out.more += r.more; out.got[o.id] = Date.now()
      if (!(orgs().find((x) => x.id === o.id) || {}).seen) out.seen[o.id] = await core.seesPrivate(get, o.login).catch((e) => { if (e.code === 'stopped') throw e })
    } catch (e) {
      if (e && e.code === 'stopped') throw e
      if (!e || !e.code) console.error('[github]', e && e.name, e && e.message)
      out.parts.push(before); out.bad.push({ id: o.id, login: o.login, code: (e && e.code) || 'other', detail: (e && e.detail) || '', at })
      if (at) out.got[o.id] = at
    }
  }
  return out
}
async function refresh() {
  if (!online() || boxBusy || off.signal.aborted) return
  boxBusy = true; redraw()
  let again = false
  try {
    await navigator.locks.request(BOX_LOCK, { ifAvailable: true }, async (lock) => {
      if (!lock) return // 别的窗口正在查,查完会通知
      const began = Date.now(), alive = aliveSince(began, () => !(readLs(LS.orgcut) >= began))
      try {
        const get = clientFor(await readToken(), alive), saved = await readOrgs()
        let me = readLs(LS.conn)
        if (!me || !me.uid) { me = await core.whoami(get); alive(); remember(me) }
        if (box && box.uid !== me.uid) box = null
        const r = await look(get, me.login)
        if (r.whole || !box) {
          const list = saved.filter((o) => o.uid === me.uid), more = await lookOrgs(list, me, alive)
          alive()
          showOrgs(list, more.seen)
          box = { v: 1, uid: me.uid, at: Date.now(), items: core.combine([r.items, ...more.parts]), more: r.more + more.more, got: more.got, bad: more.bad }
        }
        alive()
        boxErr = r.whole ? null : { code: 'incomplete', detail: '' }
        if (r.whole) { await ctx.storage.write(BOX, JSON.stringify(box)).catch(() => {}); alive() }
      } catch (e) {
        if (e && e.code === 'stopped') { // 断开了,或者换了 Token:后者用新的再查一次
          if (off.signal.aborted) return
          if (readLs(LS.cut) >= began) await ctx.storage.remove(BOX).catch(() => {})
          again = !!readLs(LS.conn)
          return
        }
        if (!e || !e.code) console.error('[github]', e && e.name, e && e.message)
        boxErr = { code: (e && e.code) || 'other', detail: (e && e.detail) || '', until: e && e.until }
      }
      writeLs(LS.box, { at: Date.now(), err: boxErr })
    })
  } finally { boxBusy = false; redraw() }
  if (again) { await wait(5); await refresh() }
}

// ── 连接 ──────────────────────────────────────────────────────────────────
const goSettings = () => ctx.app.openSettings?.('plugin-settings')
const trial = (token) => core.client(send, token, { sleep: wait, now: Date.now, gate: { get: () => 0, set: gate.set } })
/** 返回 true:换了账号,旧账号的组织 Token 一起删了。 */
async function connect(raw) {
  const token = String(raw || '').trim()
  const me = await core.whoami(trial(token)), was = readLs(LS.conn)
  // 换账号要连旧账号的组织 Token 一起删,读不出来就先不换。换同一个账号的不受影响
  const others = await readOrgs().then((l) => l.some((o) => o.uid !== me.uid), (e) => { if (was && was.uid !== me.uid) throw e; return false })
  try { await ctx.secrets.set(KEY, token) } catch { throw core.fail('secret_save') }
  writeLs(LS.cut, Date.now()) // 存好之后才作废旧的,这之前开始的都可能还拿着旧 Token
  await wait(2) // 让新的同步晚于 cut
  gate.set(null); remember(me); writeLs(LS.told, null); boxErr = null
  const dropped = others && await editOrgs((list) => list.filter((o) => o.uid === me.uid)).then(() => true, () => false) // 没删成时查询也只用 uid 对得上的
  await loadBox()
  writeLs(LS.box, { at: Date.now(), err: null })
  redraw()
  ask('manual'); refresh()
  return dropped
}
/** 加一个组织,或者给已有的换一枚。 */
async function addOrg(name, raw) {
  const token = String(raw || '').trim(), org = core.orgName(name), get = trial(token)
  if (!org) throw core.fail('org_name')
  const me = await core.whoami(get)
  const conn = readLs(LS.conn) || await core.whoami(trial(await readToken()))
  if (me.uid !== conn.uid) throw core.fail('org_other', '', { who: me.login })
  const o = await core.fetchOrg(get, org), seen = await core.seesPrivate(get, o.login)
  if (!readLs(LS.conn)) remember(conn)
  await editOrgs((list) => {
    if ((readLs(LS.conn) || {}).uid !== me.uid) throw core.fail('no_key') // 等的时候断开了
    const one = { ...o, uid: me.uid, token, exp: me.exp, writes: me.writes }, at = list.findIndex((x) => x.id === o.id)
    if (at < 0 && list.length >= core.MAX_ORGS) throw core.fail('other', 'orgs')
    return at < 0 ? [...list, one] : list.map((x, i) => (i === at ? one : x))
  }, { [o.id]: seen })
  redraw(); refresh()
}
async function dropOrg(id) {
  await editOrgs((list) => list.filter((o) => o.id !== id))
  await loadBox(); redraw()
  // 它的私有条目从盘上去掉。要等正在查的那次收手再写,免得它晚一步又写回来;可能要等几十秒,界面不等它
  navigator.locks.request(BOX_LOCK, async () => {
    await loadBox()
    if (box) await ctx.storage.write(BOX, JSON.stringify(box)).catch(() => {})
    writeLs(LS.box, { at: box ? box.at : 0, err: boxErr })
  }).then(() => { redraw(); refresh() })
}
async function disconnect() {
  // 先删组织的:中途失败时主 Token 还在,界面还是「已连接」,能再点一次
  await navigator.locks.request(ORG_LOCK, async () => {
    try { await ctx.secrets.delete(ORGS); await ctx.secrets.delete(KEY) } catch { throw core.fail('secret') }
    writeLs(LS.cut, Date.now()); writeLs(LS.conn, null); writeLs(LS.orgs, null)
  })
  gate.set(null)
  box = null; boxErr = null
  await ctx.storage.remove(BOX).catch(() => {})
  writeLs(LS.box, { at: Date.now(), err: null })
  setStatus({ phase: 'idle', code: '', ask: null })
}

// ── 窗口之间传话 ──────────────────────────────────────────────────────────
// 设置在单独的窗口里,关掉它,在它里面跑的同步就断了。所以先请开着同一个智库的窗口去做,700ms 没人应再自己来。
const handle = (kind, arg) => (kind === 'open' ? openTable() : run(kind, arg))
async function ask(kind, arg) {
  const id = `${Date.now()}-${Math.random()}`
  writeLs(LS.ask, { id, kind, arg, vault: vaultTag() })
  await wait(700)
  if (readLs(LS.ack) === id || off.signal.aborted) return
  if (root()) handle(kind, arg)
  else setStatus({ phase: 'error', code: 'vault', detail: '' })
}
function onStorage(e) {
  if (e.key === LS.status || e.key === LS.conn || e.key === LS.priv) redraw()
  if (e.key === LS.orgs) loadBox().then(redraw)
  if (e.key === LS.box) { boxErr = (readLs(LS.box) || {}).err || null; loadBox().then(redraw) }
  if (e.key !== LS.ask || !e.newValue || !root()) return
  const m = readLs(LS.ask)
  if (!m || (m.vault && m.vault !== vaultTag())) return // 别的智库的窗口发来的
  // 同一个智库开着几个窗口时只让一个去做:抢到锁的留住它,直到别的窗口都看过这条
  navigator.locks.request(`forsion-github-ask-${m.id}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return
    writeLs(LS.ack, m.id)
    handle(m.kind, m.arg)
    await wait(3000)
  })
}
/** 当前账号的收藏表在哪。'' = 没有;读不到抛错。 */
async function tablePath() {
  const l = core.parseLedger(await ctx.storage.vault().readText(LEDGER))
  const conn = readLs(LS.conn), list = Object.entries(l.accounts).filter(([, a]) => !a.creating)
  const a = (list.find(([uid]) => conn && uid === conn.uid) || (conn ? [] : list[0]) || [])[1]
  return a && (await ctx.app.readFile(a.dbPath)) !== null ? a.dbPath : ''
}
async function openTable() {
  try {
    const p = await tablePath()
    if (p) ctx.app.openFile(p)
    else ctx.notify?.(t('never'), { key: 'github' })
  } catch (e) { ctx.notify?.(errText(e && e.code ? e : { code: 'vault' }), { level: 'warning', key: 'github' }) }
}

// ── 时间 ──────────────────────────────────────────────────────────────────
const loc = () => (uiLang() === 'zh' ? 'zh-CN' : 'en-US')
const clock = (ms) => new Date(ms).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' })
const stamp = (ms) => new Date(ms).toLocaleString(loc(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const dateOf = (ms) => new Date(ms).toLocaleDateString(loc(), { year: 'numeric', month: 'numeric', day: 'numeric' })
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60_000)
  if (!Number.isFinite(m)) return ''
  if (m < 1) return t('now')
  if (m < 60) return t('min', { n: m })
  if (m < 24 * 60) return t('hour', { n: Math.floor(m / 60) })
  const d = Math.floor(m / 1440)
  return d === 1 ? t('yest') : d < 30 ? t('days', { n: d }) : dateOf(ms)
}
function statusLine(s) {
  if (s.phase === 'running') return s.text === 'reading' && s.n ? t('reading', s) : t('running')
  if (s.phase === 'error') return errText(s)
  if (s.phase === 'ask') return t('ask')
  if (s.note === 'empty') return t('empty')
  if (s.note === 'adopted') return t('adopted', { n: s.lost })
  return s.at ? t(s.added && s.added !== s.n ? 'lastAdded' : 'last', { n: s.n, added: s.added, at: stamp(s.at) }) : t('never')
}

// ── 界面 ──────────────────────────────────────────────────────────────────
const svg = (d) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON = {
  pr: svg('<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V10a3 3 0 0 0-3-3h-3M14 4.5 11.5 7 14 9.5"/>'),
  issue: svg('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>'),
}
ctx.addStyle?.(`
.ghx { height: 100%; overflow: auto; container-type: inline-size; font: var(--ui-font-body)/var(--ui-line-body) var(--font-ui); color: var(--text) }
.ghx-in { max-width: 860px; margin: 0 auto; padding: 14px 28px 40px }
.ghx h4 { margin: 22px 10px 6px; font-size: var(--ui-font-meta); font-weight: 500; color: var(--text-muted) }
.ghx-row { display: flex; gap: 12px; align-items: flex-start; width: 100%; padding: 9px 10px; border: 0; background: none; border-radius: var(--radius-sm); text-align: left; color: inherit; font: inherit; cursor: pointer }
.ghx-row:hover { background: var(--bg-hover) }
.ghx-row[aria-pressed="true"] { background: var(--sel-fill) }
.ghx-row:focus-visible { outline: none; box-shadow: var(--focus-ring) }
.ghx-row > svg { flex: none; margin-top: 2px; color: var(--text-muted) }
.ghx-t { flex: 1; min-width: 0 }
.ghx-t b { font-weight: 500; display: block; overflow-wrap: anywhere }
.ghx-sub, .ghx-when { font-size: var(--ui-font-meta); color: var(--text-muted); overflow-wrap: anywhere }
.ghx-t .ghx-sub { display: block }
.ghx-when { flex: none; margin-top: 1px }
.ghx-foot { margin: 26px 10px 0; font-size: var(--ui-font-meta); color: var(--text-muted) }
.ghx-warn { display: flex; gap: 14px; align-items: center; padding: 12px 14px; border-radius: var(--radius-md); background: var(--warning-light); margin-bottom: 4px }
.ghx-warn div { flex: 1; min-width: 0 }
.ghx-warn b { font-weight: 600; display: block }
.ghx-warn span { font-size: var(--ui-font-meta); color: var(--text-light) }
.ghx-warn button { flex: none }
@container (max-width: 520px) { .ghx-in { padding: 10px 12px 32px } .ghx-when { display: none } .ghx-warn { flex-wrap: wrap } }
.ghx-d { padding: 16px 18px 28px }
.ghx-d h2 { font-size: var(--ui-font-title); line-height: 1.4; margin: 0 0 4px; font-weight: 600; overflow-wrap: anywhere }
.ghx-d h4 { margin: 20px 0 6px }
.ghx-kv { display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 7px 10px; margin: 16px 0; font-size: var(--ui-font-meta); overflow-wrap: anywhere }
.ghx-kv i { font-style: normal; color: var(--text-muted) }
.ghx-btns { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 }
.ghx-c { padding: 8px 0 }
.ghx-md { overflow-wrap: anywhere }
.ghx-md img { max-width: 100%; height: auto }
`)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const button = (cls, label, run) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = run; return b }
const openUrl = (u) => { if (/^https:\/\/github\.com\//.test(u)) window.open(u, '_blank') }

/** 要提醒的事,列表照旧留在下面。整个没查成只说这一条;否则没查成的组织和快到期的 Token 各说一条。 */
function warnings() {
  if (boxErr) return [warning(boxErr)]
  const soon = (o) => o && o.exp && o.exp - Date.now() < 7 * DAY, conn = readLs(LS.conn), bad = (box && box.bad) || []
  const exp = (title, o) => [title, t('expD', { at: dateOf(o.exp) }), t('swap'), goSettings]
  return [
    ...bad.map((b) => { const rest = b.at ? t('orgShown', { at: ago(b.at) }) : t('orgNever'); return b.code === 'auth' ? [t('orgAuthT', { who: b.login }), rest, t('swap'), goSettings] : [t('orgErrT', { who: b.login }), `${orgErr(b)}${uiLang() === 'zh' ? '' : ' '}${rest}`, t('retry'), refresh] }),
    ...(soon(conn) ? [exp(t('expT'), conn)] : []),
    ...orgs().filter((o) => soon(o) && !bad.some((b) => b.id === o.id)).map((o) => exp(t('orgExpT', { who: o.login }), o)),
  ]
}
function warning(e) {
  const shown = box ? t('shown', { at: ago(box.at) }) : ''
  if (e.code === 'auth') return [t('authT'), t('authD', { shown }), t('swap'), goSettings]
  if (e.code === 'limit') return [t('limitT'), t('limitD', { until: clock(e.until || Date.now() + 60_000), shown })]
  if (e.code === 'offline') return [t('offT'), t('offD', { shown }), t('retry'), refresh]
  if (e.code === 'incomplete') return [t('incT'), t('incD', { shown }), t('retry'), refresh]
  if (e.code === 'secret') return [t('secretT'), errText(e), t('retry'), refresh]
  return [t('errT'), `${errText(e)}${shown}`, t('retry'), refresh]
}

function mountInbox(host, view) {
  const page = host.appendChild(el('div', 'ghx'))
  let gone = false, kind = 'all', selected = '', turn = 0, empty = null, head = null, seg = null, key = '', detail = null, from = '', uid = (readLs(LS.conn) || {}).uid
  const isShown = () => page.isConnected && page.getClientRects().length > 0 && !document.hidden
  const clear = () => { empty?.dispose(); empty = null; page.textContent = '' }
  const makeHead = () => {
    if (head) return
    head = ctx.ui.setViewHead(host, { title: '' })
    const slot = el('span')
    seg = ctx.ui.mountControl(slot, { type: 'segmented', value: kind, label: t('inbox'), onChange: (v) => { kind = v; draw() }, options: [{ value: 'all', label: t('all') }, { value: 'pr', label: t('pull') }, { value: 'issue', label: t('issue') }] })
    head.actions.append(slot, button('btn ghost sm', t('refresh'), refresh))
  }
  const dropHead = () => { seg?.dispose(); head?.dispose(); seg = head = null }
  const pick = (item) => {
    if (!view?.extendView) return openUrl(item.url)
    selected = item.key; from = item.src || ''
    detail = view.extendView.open({ id: `item-${item.key}`, title: () => `${item.repo.split('/')[1]} #${item.n}`, side: 'right', mount: (body) => mountDetail(body, item), onClose: () => { if (selected === item.key) { selected = ''; if (!gone) draw() } } })
    draw()
  }
  const rowOf = (item) => {
    const b = button('ghx-row', null, () => pick(item))
    b.dataset.key = item.key
    b.setAttribute('aria-pressed', String(selected === item.key))
    b.innerHTML = ICON[item.kind]
    const mid = el('span', 'ghx-t')
    mid.append(el('b', '', item.t), el('span', 'ghx-sub', [`${item.repo} #${item.n}`, item.why !== 'mine' && item.who, item.draft && t('draft'), item.c > 0 && t('comments', { n: item.c })].filter(Boolean).join(' · ')))
    b.append(mid, el('span', 'ghx-when', t('updated', { at: ago(Date.parse(item.at)) })))
    return b
  }
  const draw = async () => {
    const my = ++turn
    let saved = true
    try { saved = await ctx.secrets.has(KEY) } catch { /* 读不了不等于没填 */ }
    if (gone || my !== turn) return
    const now = (readLs(LS.conn) || {}).uid
    if (!saved || now !== uid || (detail && from && !orgs().some((o) => o.id === from))) { uid = now; const d = detail; detail = null; d?.close() } // 断开、换了账号或移除了它的组织,开着的详情一起收掉
    const blankAs = (o) => { const k = JSON.stringify([o.title, o.line, uiLang()]); if (k === key && empty) return; key = k; clear(); empty = ctx.ui.mountEmptyState(page, o) }
    if (!saved) { dropHead(); return blankAs({ icon: 'git-branch', title: t('startT'), line: t('startD'), action: { label: t('startBtn'), run: goSettings } }) }
    makeHead()
    const warn = warnings()
    if (!box && !warn.length) return blankAs({ icon: 'git-branch', title: t('loading'), line: '' })
    if (box && !box.items.length && !warn.length) return blankAs({ icon: 'git-branch', title: t('none'), line: t('noneD') })
    key = ''
    const top = page.scrollTop, focus = page.contains(document.activeElement) ? document.activeElement.dataset.key : ''
    clear()
    const list = page.appendChild(el('div', 'ghx-in'))
    for (const one of warn) {
      const w = list.appendChild(el('div', 'ghx-warn')), words = w.appendChild(el('div'))
      w.setAttribute('role', 'status')
      words.append(el('b', '', one[0]), el('span', '', one[1]))
      if (one[2]) w.append(button('btn primary sm', one[2], one[3]))
    }
    if (box) {
      const items = box.items.filter((i) => kind === 'all' || i.kind === kind)
      for (const why of core.WHY) {
        const some = items.filter((i) => i.why === why)
        if (some.length) list.append(el('h4', '', `${t(why)} · ${some.length}`), ...some.map(rowOf))
      }
      if (!items.length) list.append(el('div', 'ghx-foot', t('noneKind')))
      if (box.more) list.append(el('div', 'ghx-foot', t('more', { n: box.more })))
      list.append(el('div', 'ghx-foot', (boxErr ? '' : t('checked', { at: ago(box.at) })) + t(orgs().length ? 'scopeOrgs' : 'scopeNote')))
    }
    page.scrollTop = top
    if (focus) [...page.querySelectorAll('.ghx-row')].find((b) => b.dataset.key === focus)?.focus({ preventScroll: true })
  }
  // 看得见时:上次查过 2 分钟以上就查一次,之后每 10 分钟一次;限流到点、断网后每分钟试一次
  const due = () => {
    if (!isShown() || boxBusy) return
    const last = Math.max(box ? box.at : 0, (readLs(LS.box) || {}).at || 0), age = Date.now() - last
    if (boxErr ? !['auth', 'no_key', 'denied'].includes(boxErr.code) && Date.now() >= (boxErr.until || 0) && age >= TICK - 1000 : age >= POLL) refresh()
  }
  views.add(draw)
  loadBox().then(async () => {
    if (gone) return
    await draw()
    if (!gone && isShown() && (!box || Date.now() - box.at > 2 * TICK) && Date.now() >= gate.get()) refresh()
  })
  const beat = setInterval(() => { due(); if (isShown() && box) draw() }, TICK)
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver((x) => { if (x.some((e) => e.isIntersecting)) due() }) : null
  seen?.observe(page)
  const offLocale = ctx.subscribeLocale?.(() => { dropHead(); key = ''; draw() })
  return () => { gone = true; views.delete(draw); clearInterval(beat); seen?.disconnect(); offLocale?.(); empty?.dispose(); dropHead(); page.remove() }
}

/** 这一条是哪枚 Token 查到的,详情就用哪枚;那个组织已经移除就当找不到。 */
async function tokenOf(item) {
  if (!item.src) return readToken()
  const o = (await readOrgs()).find((x) => x.id === item.src)
  if (!o) throw core.fail('absent')
  return o.token
}
/** 右侧详情。名称、链接先用列表里的,其余现取,不存盘。 */
function mountDetail(body, item) {
  const page = body.appendChild(el('div', 'ghx'))
  const parts = []
  let gone = false
  const md = (parent, markdown) => { const d = parent.appendChild(el('div', 'ghx-md')); parts.push(ctx.ui.mountMarkdown(d, { markdown })) }
  const draw = (d, err) => {
    for (const p of parts.splice(0)) p.dispose()
    page.textContent = ''
    const box = page.appendChild(el('div', 'ghx-d'))
    const state = d ? t(d.state === 'open' && item.kind === 'pr' ? 's_openpr' : `s_${d.state}`) : ''
    box.append(el('h2', '', d ? d.title : item.t), el('div', 'ghx-sub', [`${item.repo} #${item.n}`, state, t(item.why)].filter(Boolean).join(' · ')))
    const bar = box.appendChild(el('div', 'ghx-btns'))
    bar.append(button('btn primary sm', t('open'), () => openUrl(item.url)), button('btn sm', t('copy'), async () => { try { await navigator.clipboard.writeText(item.url); ctx.notify?.(t('copied'), { key: 'github-copy' }) } catch { /* 剪贴板不给用 */ } }))
    if (err) { box.append(el('div', 'ghx-foot', err.code === 'absent' ? t('gone') : errText(err)), button('btn sm', t('retry'), load)); return }
    if (!d) { box.append(el('div', 'ghx-foot', t('loading'))); return }
    const kv = box.appendChild(el('div', 'ghx-kv')), put = (k, v) => { if (v) kv.append(el('i', '', k), el('span', '', v)) }
    put(t('author'), d.who)
    if (d.from) put(t('branch'), `${d.from} → ${d.to}`)
    if (Number.isInteger(d.files)) put(t('change2'), t('filesN', { n: d.files, a: d.plus, b: d.minus }))
    if (d.reviews) {
      const me = (readLs(LS.conn) || {}).login, names = (l) => l.map((w) => (w === me ? t('you') : w)).join(t('sep'))
      put(t('reviewK'), [d.reviews.ok.length && t('okBy', { who: names(d.reviews.ok) }), d.reviews.no.length && t('noBy', { who: names(d.reviews.no) }), d.reviews.waiting.length && t('waitFor', { who: names(d.reviews.waiting) })].filter(Boolean).join(uiLang() === 'zh' ? '，' : ', ') || t('noReview'))
    }
    if (d.labels) put(t('labels'), d.labels.join(t('sep')))
    if (item.kind === 'pr') put(t('checks'), t('checksD'))
    if (d.partial) box.append(el('div', 'ghx-sub', t('partial')))
    const text = core.tidy(d.body)
    if (text) md(box, text); else box.append(el('div', 'ghx-sub', t('noBody')))
    if (d.comments === null) box.append(el('div', 'ghx-foot', t('noComments')))
    else if (d.comments.length) {
      box.append(el('h4', '', t('latest')))
      for (const c of d.comments) { const one = box.appendChild(el('div', 'ghx-c')); one.append(el('div', 'ghx-sub', `${c.who} · ${ago(Date.parse(c.at))}`)); md(one, core.tidy(c.body)) }
    }
  }
  const load = async () => {
    draw(null)
    try {
      const d = await core.fetchDetail(clientFor(await tokenOf(item), aliveSince(Date.now(), () => !gone)), item)
      if (!gone) draw(d)
    } catch (e) {
      if (gone || off.signal.aborted) return
      if (e && e.code === 'stopped') { if (readLs(LS.conn)) { await wait(5); if (!gone) load() } return } // 换了 Token:用新的再取
      draw(null, e && e.code ? e : core.fail('other', String((e && e.name) || 'error')))
    }
  }
  load()
  return () => { gone = true; for (const p of parts) p.dispose(); page.remove() }
}

/** 「星标」标签:表在就把这个标签就地换成它(宿主的多维表);不在就说明缺什么。 */
function mountStars(host, view) {
  const main = !view || view.surface === undefined || view.surface === 'main'
  let gone = false, turn = 0, shown = '', empty = null, jumped = false
  const show = (title, line, label, run) => {
    const k = JSON.stringify([title, line, label])
    if (k === shown) return
    shown = k
    empty?.dispose()
    empty = ctx.ui.mountEmptyState(host, { icon: 'bookmark', title, line, ...(label ? { action: { label, run } } : {}) })
  }
  const draw = async () => {
    const my = ++turn
    if (!root()) return show(t('noVault'), t('noVaultD'))
    if (!supported()) return show(t('stars'), t('e.unsupported'))
    const s = status()
    let path = '', saved = true
    try { path = await tablePath() } catch { /* 读不到就按没有显示,这里只看不写;同步时会报 */ }
    try { saved = await ctx.secrets.has(KEY) } catch { /* 读不了不等于没填 */ }
    if (gone || my !== turn) return
    if (path) {
      show(t('stars'), statusLine(s), t('openIt'), () => ctx.app.openFile(path))
      // 只在这个标签正显示着时换,免得把别的标签顶掉;换过一次又回到这里就留着按钮
      if (main && !jumped && host.isConnected && host.getClientRects().length) { jumped = true; ctx.app.openFile(path) }
      return
    }
    if (s.phase === 'ask') return show(t('ask'), '', t('goto'), goSettings)
    if (s.phase === 'running') return show(t('running'), s.text === 'reading' ? statusLine(s) : '')
    if (!saved) return show(t('startT'), t('startD'), t('startBtn'), goSettings)
    if (s.phase === 'error' && s.code !== 'no_key') return show(t('failS'), errText(s), t(s.code === 'auth' ? 'swap' : 'syncBtn'), s.code === 'auth' ? goSettings : () => ask('manual'))
    show(t('firstT'), s.note === 'empty' ? t('empty') : t('firstD'), t('syncBtn'), () => ask('manual'))
  }
  views.add(draw)
  draw()
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver((x) => { if (x.some((e) => e.isIntersecting)) draw() }) : null
  seen?.observe(host)
  const offLocale = ctx.subscribeLocale?.(draw)
  return () => { gone = true; views.delete(draw); seen?.disconnect(); offLocale?.(); empty?.dispose() }
}

function mountSettings(page) {
  let saved = null, msg = '', scope = 'pub', changing = false, gone = false, form = null, orgMsg = ''
  // form = 正在填的组织:{ name, fixed },fixed = 给已有的换一枚
  const draw = () => {
    if (gone) return
    if (!online()) { page.update({ state: { kind: 'empty', title: t('title'), desc: t('e.unsupported') } }); return }
    const s = status(), conn = readLs(LS.conn), busy = s.phase === 'running', groups = []
    if (saved && !changing) {
      const about = [msg || t('whoD'), conn && conn.writes && t('whoWrites'), conn && conn.exp && t('whoExp', { at: dateOf(conn.exp) })].filter(Boolean).join(uiLang() === 'zh' ? '' : ' ')
      groups.push({ id: 'conn', title: t('connect'), items: [{ type: 'button', id: 'who', title: conn ? t('who', conn) : t('connect'), desc: about, buttons: [{ label: t('change'), onClick: () => { changing = true; msg = ''; draw() } }, { label: t('disconnect'), confirm: { title: t('disconnectQ'), message: t('disconnectM'), confirmLabel: t('disconnect'), danger: true }, onClick: drop }] }] })
    } else {
      groups.push({ id: 'conn', title: t('connect'), items: [
        { type: 'segmented', id: 'scope', title: t('scopeRow'), desc: t(scope === 'priv' ? 'scopePrivD' : 'scopePubD'), value: scope, options: [{ value: 'pub', label: t('scopePub') }, { value: 'priv', label: t('scopePriv') }], onChange: (v) => { scope = v; draw() } },
        { type: 'button', id: 'get', title: t('getRow'), desc: t('getDesc'), buttons: [{ label: t('getBtn'), kind: 'primary', onClick: () => { window.open(core.newTokenUrl(scope === 'priv'), '_blank') } }] },
        { type: 'input', id: 'token', inputType: 'password', title: t('tokenRow'), desc: msg || t('tokenDesc'), placeholder: t('tokenPh'), button: { label: t('save'), onClick: tryConnect } },
        ...(changing ? [{ type: 'button', id: 'keep', title: conn ? t('who', conn) : t('connect'), buttons: [{ label: t('cancel'), onClick: () => { changing = false; msg = ''; draw() } }] }] : []),
      ] })
      if (!changing) groups.push({ id: 'why', title: t('whyT'), items: [{ type: 'button', id: 'why', title: t('whyRow'), desc: t('whyDesc'), buttons: [] }] })
    }
    if (saved && !changing) groups.push(orgGroup())
    if (s.phase === 'ask' && s.ask) {
      const a = s.ask, again = (label, title, message) => ({ label, confirm: { title, message, confirmLabel: label, danger: false }, onClick: () => ask('recreate') })
      groups.push({ id: 'ask', title: t(a.kind === 'adopt' ? 'adoptT' : 'missT'), items: [{ type: 'button', id: 'ask', title: a.now || a.was, desc: t(a.kind === 'adopt' ? 'adoptD' : a.now ? 'missFound' : 'missNone', a),
        buttons: a.kind === 'adopt' ? [{ label: t('adopt'), kind: 'primary', onClick: () => ask('adopt', a.now) }, again(t('fresh'), t('freshQ'), t('freshM'))] : [...(a.now ? [{ label: t('useFound'), kind: 'primary', onClick: () => ask('relink', a.now) }] : []), again(t('recreate'), t('recreateQ'), t('recreateM'))] },
      ...(a.more || []).map((p) => ({ type: 'button', id: `ask-${p}`, title: p, desc: t('alsoFound'), buttons: [{ label: t(a.kind === 'adopt' ? 'adopt' : 'useFound'), onClick: () => ask(a.kind === 'adopt' ? 'adopt' : 'relink', p) }] }))] })
    }
    if (saved || s.at) groups.push({ id: 'sync', title: t('sync'), items: [
      { type: 'button', id: 'sync', title: t('syncRow'), desc: `${statusLine(s)}${s.phase === 'ok' ? (uiLang() === 'zh' ? '' : ' ') + t('auto') : ''}`, buttons: [{ label: t('openBtn'), onClick: () => ask('open') }, { label: t('syncBtn'), kind: 'primary', disabled: busy || !saved, onClick: () => ask('manual') }] },
      { type: 'switch', id: 'priv', title: t('privRow'), desc: t('privDesc'), value: readLs(LS.priv) === true, onChange: async (on) => { writeLs(LS.priv, on); if (on && saved) ask('manual') } },
    ] })
    page.update({ groups })
  }
  const orgGroup = () => {
    const list = orgs(), gap = uiLang() === 'zh' ? '' : ' ', edit = (f) => { form = f; orgMsg = ''; draw() }
    const items = list.map((o) => ({ type: 'button', id: `org-${o.id}`, title: o.login, desc: [t(o.seen ? 'orgSees' : 'orgBlind'), o.writes && t('whoWrites'), o.exp && t('whoExp', { at: dateOf(o.exp) })].filter(Boolean).join(gap),
      buttons: [{ label: t('change'), onClick: () => edit({ name: o.login, fixed: true }) }, { label: t('orgDrop'), confirm: { title: t('orgDropQ', { who: o.login }), message: t('orgDropM'), confirmLabel: t('orgDrop'), danger: true }, onClick: () => tryOrg(() => dropOrg(o.id)) }] }))
    if (form) {
      const go = () => { const org = core.orgName(form.name); if (!org) { orgMsg = t('e.org_name'); return draw() } window.open(core.newTokenUrl(true, org), '_blank') }
      const save = (v) => { const { name } = form; if (String(v || '').trim()) return tryOrg(() => addOrg(name, v)) }
      items.push(
        ...(form.fixed ? [] : [{ type: 'input', id: 'org-name', title: t('orgNameRow'), desc: t('orgNameD'), placeholder: 'acme-lab', value: form.name, onChange: (v) => { form.name = v } }]),
        { type: 'button', id: 'org-get', title: t(form.fixed ? 'orgGetRow2' : 'orgGetRow'), desc: t('orgGetD'), buttons: [{ label: t('getBtn'), kind: 'primary', onClick: go }] },
        { type: 'input', id: 'org-token', inputType: 'password', title: t(form.fixed ? 'orgTokenRow2' : 'orgTokenRow'), desc: orgMsg || t('tokenDesc'), placeholder: t('tokenPh'), button: { label: t('save'), onClick: save } },
        { type: 'button', id: 'org-cancel', title: form.fixed ? form.name : t('orgAddRow'), buttons: [{ label: t('orgCancel'), onClick: () => edit(null) }] })
    } else if (list.length >= core.MAX_ORGS) items.push({ type: 'button', id: 'org-add', title: t('orgAddRow'), desc: orgMsg || t('orgFull', { n: core.MAX_ORGS }), buttons: [] })
    else items.push({ type: 'button', id: 'org-add', title: t('orgAddRow'), desc: orgMsg || t('orgAddD'), buttons: [{ label: t('orgAddBtn'), onClick: () => edit({ name: '' }) }] })
    return { id: 'orgs', title: t('orgs'), items }
  }
  async function tryOrg(work) {
    orgMsg = t('checking'); draw()
    try { await work(); form = null; orgMsg = '' } catch (e) { orgMsg = errText(e && e.code ? e : { code: 'other', detail: '' }) }
    draw()
  }
  async function tryConnect(value) {
    if (!String(value || '').trim()) return
    msg = t('checking'); draw()
    try { const dropped = await connect(value); saved = true; changing = false; msg = dropped ? t('orgSwitched') : ''; form = null } catch (e) { msg = errText(e && e.code ? e : { code: 'other', detail: '' }) }
    draw()
  }
  async function drop() { try { await disconnect(); saved = false; msg = ''; form = null } catch (e) { msg = errText(e) } draw() }
  views.add(draw)
  draw()
  ctx.secrets?.has(KEY).then((v) => { saved = v; draw() }, () => { saved = true; msg = t('e.secret'); draw() })
  // 跑着的窗口被关掉时状态会停在「正在同步」,没人拿着锁就收回来
  navigator.locks?.query().then((q) => { if (!q.held.some((l) => l.name === RUN_LOCK) && status().phase === 'running') setStatus({ phase: 'idle' }) })
  const offLocale = ctx.subscribeLocale?.(draw)
  return () => { gone = true; views.delete(draw); offLocale?.() }
}

// ── 装上 ──────────────────────────────────────────────────────────────────
ctx.registerSettingsPage?.({ title: () => t('title'), keywords: 'github star 星标 token issue pr pull request 收藏', mount: mountSettings })
if (ctx.registerView && ctx.ui?.mountEmptyState && ctx.ui.setViewHead) {
  ctx.registerView({ id: 'inbox', title: both('inbox'), icon: 'git-branch', mount: mountInbox, singleton: true })
  ctx.registerView({ id: 'stars', title: both('stars'), icon: 'bookmark', mount: mountStars, singleton: true })
  ctx.registerCommand({ id: 'github.inbox', title: () => t('cmdInbox'), run: () => ctx.openView?.('inbox') })
}
ctx.registerCommand({ id: 'github.sync', title: () => t('cmdSync'), run: () => ask('manual') })
ctx.registerCommand({ id: 'github.open', title: () => t('cmdOpen'), run: () => ask('open') })

let timer, opened = ''
function tick() {
  if (off.signal.aborted) return
  timer = setTimeout(tick, root() ? TICK : 3000) // 智库是打开笔记时才恢复的,没恢复前勤看一眼
  if (!root() || !supported()) return
  if (opened !== root()) { opened = root(); redraw() }
  const s = status(), tried = readLs(LS.tried)
  if (s.phase === 'ask' || s.phase === 'idle' && !readLs(LS.conn)) return // 等用户决定,或者还没连接
  const sinceTry = tried && tried.vault === vaultTag() ? Date.now() - tried.at : Infinity
  if (Date.now() - (s.at || 0) >= DAY && sinceTry >= RETRY_EVERY && Date.now() >= gate.get()) run('auto')
}
if (navigator.locks) {
  window.addEventListener('storage', onStorage, { signal: off.signal })
  tick()
}

return () => {
  off.abort()
  clearTimeout(timer)
  views.clear()
}
