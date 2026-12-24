// 假的 GitHub 接口:字段照官方 REST 文档,内容全是编的。单测和真界面台架共用。
// 没有 import / export,台架把它原样拼进插件代码里。
function makeGithub(n = 3) {
  const g = { stars: [], items: [], calls: [], token: 'github_pat_TEST', me: { id: 7, login: 'octo-demo' }, offline: false, status: 0, headers: {}, hook: null, incomplete: 0, perPage: 100, extraHead: {}, noPull: false, peak: 0, flying: 0, nextId: 1000 }
  const LANGS = ['TypeScript', 'Rust', 'Go', null]
  g.star = (name, x = {}) => { const i = g.stars.length, s = { id: g.nextId++, full_name: name, description: `第 ${i} 个`, language: LANGS[i % 4], stargazers_count: 100 + i, private: false, html_url: `https://github.com/${name}`, starred_at: new Date(Date.UTC(2026, 0, 1, 12) + i * 86_400_000).toISOString(), ...x }; g.stars.push(s); return s }
  g.unstar = (id) => { g.stars = g.stars.filter((s) => s.id !== id) }
  g.item = (num, kind, title, x = {}) => { const { repo = 'octo-notes/editor', who = 'lin-demo', review = [], assign = [], ...rest } = x; const it = { repo, number: num, kind, title, who, review, assign, comments: [], updated_at: new Date(Date.now() - 3600_000).toISOString(), body: '说明', state: 'open', ...rest }; g.items.push(it); return it }
  for (let i = 0; i < n; i++) g.star(`octo-notes/repo-${i + 1}`)
  const raw = (i) => ({ number: i.number, title: i.title, user: { login: i.who }, state: i.state, draft: i.draft, body: i.body, comments: i.comments.length, updated_at: i.updated_at, html_url: `https://github.com/${i.repo}/${i.kind === 'pr' ? 'pull' : 'issues'}/${i.number}`, repository_url: `https://api.github.com/repos/${i.repo}`, ...(i.kind === 'pr' ? { pull_request: {} } : {}), labels: [{ name: 'bug' }] })
  const reply = (status, data, headers = {}) => { const text = JSON.stringify(data); return { status, headers: { 'x-ratelimit-remaining': '4999', ...g.extraHead, ...headers }, url: '', bytes: new TextEncoder().encode(text), text: () => text, json: () => JSON.parse(text) } }
  g.request = async (url, init) => {
    g.flying++; g.peak = Math.max(g.peak, g.flying)
    try {
      await new Promise((r) => setTimeout(r, 1))
      const u = new URL(url), p = u.pathname
      g.calls.push({ path: p, q: u.searchParams.get('q') || '', page: u.searchParams.get('page'), method: init.method, headers: init.headers })
      if (u.host !== 'api.github.com') throw Object.assign(new Error(`${u.host} is not in`), { code: 'net_domain_not_declared' })
      if (g.hook) { const r = g.hook(p, u); if (r) return reply(r.status, r.data || {}, r.headers) }
      if (g.offline) throw Object.assign(new Error('net::ERR_INTERNET_DISCONNECTED https://secret.example'), { code: 'net_failed' })
      if (!init.headers['User-Agent']) return reply(403, { message: 'Request forbidden by administrative rules' })
      if (init.headers.Authorization !== `Bearer ${g.token}`) return reply(401, { message: 'Bad credentials' })
      if (g.status) return reply(g.status, { message: 'x' }, g.headers)
      if (p === '/user') return reply(200, g.me)
      if (p === '/user/starred') {
        const page = Number(u.searchParams.get('page')), all = [...g.stars].sort((a, b) => (a.starred_at < b.starred_at ? -1 : 1)), at = (page - 1) * g.perPage
        const list = all.slice(at, at + g.perPage).map(({ starred_at, ...repo }) => ({ starred_at, repo }))
        return reply(200, list, at + g.perPage < all.length ? { link: `<https://api.github.com/user/starred?page=${page + 1}>; rel="next", <x>; rel="last"` } : {})
      }
      if (p === '/search/issues') {
        const q = u.searchParams.get('q'), who = (/(review-requested|assignee|author):(\S+)/.exec(q) || []), L = g.items.filter((i) => i.state === 'open' && (who[1] === 'review-requested' ? i.kind === 'pr' && i.review.includes(who[2]) : who[1] === 'assignee' ? i.assign.includes(who[2]) : i.who === who[2]))
        const cut = g.incomplete > 0 ? (g.incomplete--, L.slice(0, 1)) : L
        return reply(200, { total_count: L.length, incomplete_results: cut !== L, items: cut.slice(0, 100).map(raw) })
      }
      const m = /^\/repos\/([^/]+\/[^/]+)\/(pulls|issues)\/(\d+)(?:\/(reviews|comments))?$/.exec(p)
      const it = m && g.items.find((i) => i.repo === m[1] && i.number === Number(m[3]))
      if (!it) return reply(404, { message: 'Not Found' })
      if (m[4] === 'comments') { const page = Number(u.searchParams.get('page')), per = Number(u.searchParams.get('per_page')); return reply(200, it.comments.slice((page - 1) * per, page * per)) }
      if (m[2] === 'pulls') {
        if (g.noPull) return reply(403, { message: 'Resource not accessible by personal access token' })
        if (m[4] === 'reviews') return reply(200, it.reviews || [])
        return reply(200, { ...raw(it), head: { ref: 'fix/x' }, base: { ref: 'main' }, changed_files: 7, additions: 148, deletions: 36, requested_reviewers: it.review.map((login) => ({ login })), requested_teams: [] })
      }
      return reply(200, raw(it))
    } finally { g.flying-- }
  }
  return g
}
