/**
 * GitHub 插件自检:node check.mjs [名字里的字]
 * 假 GitHub + 假宿主跑真的 main.js。会丢用户内容的规矩标 R1–R7:
 *   R1 单元格还是插件上次写的值才更新,用户的列、标签、正文不碰
 *   R2 星标全部翻完才判断「已取消」,中途失败一格不改
 *   R3 用户删掉的行不再加回来;已同步记录读不到就停下,记录没了但表还在先问
 *   R4 表被挪走、改名、删掉先问,不另建,不覆盖同名文件
 *   R5 第一次全部取到才建表
 *   R6 待处理没查成或没查全,留着上次的列表
 *   R7 私有仓库缺省不写进表;Token 不进智库、记录、状态和提示
 * 真宿主里「边打字边同步」和界面由 test/ui.cjs 看。
 */
import { strict as A } from 'node:assert'
import { readFileSync } from 'node:fs'
import { SRC, core, makeGithub, makeHost, sleep } from './test/fake-host.mjs'

const only = process.argv[2], all = [], T = (n, f) => all.push([n, f])
const synced = async (n = 3, o) => { const g = makeGithub(n), h = makeHost(g, o); const s = await h.sync(); A.equal(s.phase, 'ok', JSON.stringify(s)); return { g, h } }
const ledger = (h) => JSON.parse(h.data.get('ledger.json'))
const dbs = (h) => [...h.vault.keys()].filter((k) => k.endsWith('.db'))
const ok = (s) => A.equal(s.phase, 'ok', JSON.stringify(s))
const err = (s, code) => A.deepEqual([s.phase, s.code], ['error', code], JSON.stringify(s))

T('首次同步:列、视图、行都对;新收藏的在最上面;收藏于不是日期列', async () => {
  const { h } = await synced(4); const d = h.db()
  A.deepEqual(d.columns.map((c) => `${c.id}:${c.name}:${c.type}`), ['title:仓库:text', 'tags:我的标签:multiselect', 'desc:说明:text', 'use:打算怎么用:text', 'lang:语言:select', 'stars:星数:number', 'at:收藏于:text', 'state:在 GitHub:select', 'url:链接:url'])
  A.deepEqual(d.views.map((v) => v.type), ['table', 'kanban'])
  A.deepEqual(d.rows.map((r) => r.cells.title), ['octo-notes/repo-4', 'octo-notes/repo-3', 'octo-notes/repo-2', 'octo-notes/repo-1'])
  const { _gh, ...cells } = h.row(1000).cells
  A.deepEqual(cells, { title: 'octo-notes/repo-1', desc: '第 0 个', lang: 'TypeScript', stars: 100, at: '2026-01-01', state: '收藏中', url: 'https://github.com/octo-notes/repo-1' })
  A.equal(_gh.split('.').length, 7); A.equal(h.notes.length, 0, '成功不弹提示')
})
T('英文界面:文件名、列名是英文,之后换语言不改名、状态词不变', async () => {
  const { g, h } = await synced(1, { locale: 'en', file: 'Plugins/github/Stars.db' })
  A.equal(h.db().columns[0].name, 'Repository'); h.locale = 'zh'; g.star('a/b'); ok(await h.sync())
  A.deepEqual(dbs(h), ['Plugins/github/Stars.db']); A.equal(h.row(1001).cells.state, 'Starred')
})
T('翻页取全;同时在飞不超过 3 个;每个请求都是 GET', async () => {
  const { g, h } = await synced(250); A.equal(h.db().rows.length, 250); g.calls.length = 0; ok(await h.sync()); A.equal(g.calls.filter((c) => c.path === '/user/starred').length, 3)
  A.ok(g.peak <= 3); A.ok(g.calls.every((c) => c.method === 'GET'))
})
T('重复同步:不多出行,没变化就不写', async () => { const { h } = await synced(); const n = h.writes, before = h.vault.get(h.file); ok(await h.sync()); A.equal(h.writes, n); A.equal(h.vault.get(h.file), before) })
T('R1 单元格:改过的、清空的不动;没改的更新;自己的列、标签、正文、行序不碰', async () => {
  const { g, h } = await synced()
  h.user((d) => { d.columns.push({ id: 'mine', name: '我加的', type: 'text' }); const r = d.rows.find((x) => x.id === 'gh-1000'); Object.assign(r.cells, { desc: '我自己写的说明', tags: ['想试'], use: '周末看', mine: '1' }); r.body = '## 笔记\n一个字都不能少'; delete r.cells.lang; d.rows.reverse() })
  const order = h.db().rows.map((r) => r.id)
  Object.assign(g.stars[0], { description: '新说明', stargazers_count: 999, language: 'Zig' }); g.stars[1].description = null
  ok(await h.sync()); const r = h.row(1000)
  A.deepEqual([r.cells.desc, r.cells.stars, r.cells.lang, r.cells.tags, r.cells.use, r.cells.mine, r.body], ['我自己写的说明', 999, undefined, ['想试'], '周末看', '1', '## 笔记\n一个字都不能少'])
  A.equal(h.row(1001).cells.desc, undefined, 'GitHub 明确没有就清空'); A.deepEqual(h.db().rows.map((x) => x.id), order)
  g.stars[0].description = '我自己写的说明'; ok(await h.sync()); g.stars[0].description = '又变了'; ok(await h.sync())
  A.equal(h.row(1000).cells.desc, '我自己写的说明', '碰巧和 GitHub 一样过,也还是用户的')
})
T('R1 标记没了就全当用户的;列删掉或改了类型就不写', async () => {
  const { g, h } = await synced(); h.cell(1000, '_gh', undefined); h.user((d) => { d.columns = d.columns.filter((c) => c.id !== 'url'); d.columns.find((c) => c.id === 'stars').type = 'text' })
  Object.assign(g.stars[0], { description: 'x' }); Object.assign(g.stars[1], { stargazers_count: 5, description: 'y' }); g.star('n/new'); ok(await h.sync())
  A.equal(h.row(1000).cells.desc, '第 0 个'); A.equal(h.row(1001).cells.stars, 101); A.equal(h.row(1001).cells.desc, 'y'); A.ok(!('url' in h.row(1003).cells) && !('stars' in h.row(1003).cells))
})
T('仓库改名:还是原来那一行', async () => { const { g, h } = await synced(); h.cell(1000, 'use', '留着'); g.stars[0].full_name = 'new-home/renamed'; ok(await h.sync()); A.equal(h.db().rows.length, 3); A.deepEqual([h.row(1000).cells.title, h.row(1000).cells.use], ['new-home/renamed', '留着']) })
T('新语言:选项补上,用户改过的选项顺序不动', async () => { const { g, h } = await synced(); h.user((d) => { d.columns.find((c) => c.id === 'lang').options = ['我的', 'Go', 'Rust', 'TypeScript'] }); g.star('a/z', { language: 'Zig' }); ok(await h.sync()); A.deepEqual(h.db().columns.find((c) => c.id === 'lang').options, ['我的', 'Go', 'Rust', 'TypeScript', 'Zig']) })
T('R2 取消星标:行和笔记留着,只改一格;再收藏回来又是收藏中', async () => {
  const { g, h } = await synced(); h.cell(1000, 'use', '留着'); const old = g.stars[0]; g.unstar(1000); ok(await h.sync())
  A.deepEqual([h.row(1000).cells.state, h.row(1000).cells.use, h.row(1000).cells.stars], ['已取消', '留着', 100]); const n = h.writes; ok(await h.sync()); A.equal(h.writes, n)
  g.stars.push(old); ok(await h.sync()); A.equal(h.row(1000).cells.state, '收藏中')
})
T('R2 翻到一半断了:一格不改', async () => {
  const { g, h } = await synced(250); const before = h.vault.get(h.file); g.stars.forEach((s) => { s.stargazers_count = 1 }); g.unstar(1000)
  g.hook = (p, u) => (u.searchParams.get('page') === '3' ? { status: 502 } : null); err(await h.sync(), 'busy'); A.equal(h.vault.get(h.file), before)
})
T('R2 翻页途中取消别的星标,挤掉的那个不误标', async () => {
  const { g, h } = await synced(250); let once = true
  g.hook = (p, u) => { if (once && u.searchParams.get('page') === '2') { once = false; g.unstar(1000) } return null } // 第 101 个挪进已经翻过的第一页
  const gone = () => h.db().rows.filter((r) => r.cells.state === '已取消').map((r) => r.id).join(); ok(await h.sync()); A.equal(once, false); A.equal(gone(), '', '第一页翻到过的,留到下一次再标'); ok(await h.sync()); A.equal(gone(), 'gh-1000')
})
T('R2 忽然说一个星标也没有:不当真', async () => { const { g, h } = await synced(); const before = h.vault.get(h.file); g.stars = []; err(await h.sync(), 'nostars'); A.equal(h.vault.get(h.file), before) })
T('R3 用户删掉的行不再加回来;新的照常加', async () => { const { g, h } = await synced(); h.user((d) => { d.rows = d.rows.filter((r) => r.id !== 'gh-1001') }); g.star('a/new'); ok(await h.sync()); A.equal(h.row(1001), undefined); A.ok(h.row(1003)) })
T('R3 记录读不到、坏了:停下,不写', async () => {
  const { g, h } = await synced(); g.star('a/new'); const before = h.vault.get(h.file)
  h.readFails = (p) => p === 'ledger.json'; err(await h.sync(), 'ledger'); h.readFails = null
  const good = h.data.get('ledger.json'); for (const bad of ['', '{', '{}', '{"v":1,"accounts":{"7":{}}}', '{"v":1,"accounts":{"7":{"dbPath":"a.db","lang":"zh","seen":{"1000":"x"}}}}']) { h.data.set('ledger.json', bad); err(await h.sync(), 'ledger'); A.equal(h.data.get('ledger.json'), bad) }
  A.equal(h.vault.get(h.file), before); h.data.set('ledger.json', good); ok(await h.sync()); A.ok(h.row(1003))
})
T('R3 R4 记录没了但表还在:先问;接上后缺的当删过的,只加新的', async () => {
  const { g, h } = await synced(); h.user((d) => { d.rows = d.rows.filter((r) => r.id !== 'gh-1001') }); h.data.clear(); const s = await h.sync()
  A.deepEqual([s.phase, s.ask], ['ask', { kind: 'adopt', now: h.file, more: [] }]); A.equal(dbs(h).length, 1); A.equal(h.notes.length, 1)
  const a = await act(h, 0); ok(a); A.deepEqual([a.note, a.lost], ['adopted', 1]); g.star('a/new'); g.stars[0].stargazers_count = 7; ok(await h.sync())
  A.equal(h.row(1001), undefined); A.ok(h.row(1003)); A.equal(h.row(1000).cells.stars, 7, '标记在行里,换了电脑也认得出是插件写的')
})
T('R4 表被挪走:先问,不另建;用找到的那张接着更新', async () => {
  const { g, h } = await synced(); h.vault.set('别处/我的星标.db', h.vault.get(h.file)); h.vault.delete(h.file); g.star('a/new'); const s = await h.sync()
  A.deepEqual(s.ask, { kind: 'missing', was: h.file, now: '别处/我的星标.db', more: [] }); A.deepEqual(dbs(h), ['别处/我的星标.db']); ok(await act(h, 0)); A.ok(h.row(1003, '别处/我的星标.db')); A.equal(dbs(h).length, 1)
})
T('R4 表被删掉:先问;自动同步等着不再跑;点重新建才建', async () => {
  const { g, h } = await synced(); h.vault.clear(); A.equal((await h.sync()).ask.now, ''); const n = g.calls.length; h.ls.delete('plugin.github.tried'); const p = h.boot(); await sleep(20); await h.idle(); p.stop(); A.equal(g.calls.length, n)
  A.equal(dbs(h).length, 0); ok(await act(h, 0)); A.equal(h.db().rows.length, 3)
})
T('R4 同一个位置换成了用户别的表:先问,不往里写', async () => { const { g, h } = await synced(); const mine = JSON.stringify({ version: 3, name: 'x', columns: [{ id: 'title', name: 'a', type: 'text' }], rows: [{ id: 'r', cells: {} }], views: [] }); h.vault.set(h.file, mine); g.star('a/n'); A.equal((await h.sync()).phase, 'ask'); A.equal(h.vault.get(h.file), mine) })
T('R4 同名文件是用户的:换个名字建,不覆盖;建的那一刻冒出来也不覆盖', async () => {
  const g = makeGithub(1), h = makeHost(g); h.vault.set(h.file, '{"mine":1}'); ok(await h.sync()); A.equal(h.vault.get(h.file), '{"mine":1}'); A.ok(h.vault.has('Plugins/github/星标 @octo-demo.db'))
  const k = makeHost(g); k.beforeCreate = (p) => k.vault.set(p, 'x'); err(await k.sync(), 'write'); A.equal(k.vault.get(k.file), 'x'); A.ok(!k.data.has('ledger.json'))
})
T('R5 第一次没取全:不建表,不留记录', async () => { const g = makeGithub(150), h = makeHost(g); g.hook = (p, u) => (u.searchParams.get('page') === '2' ? { status: 500 } : null); err(await h.sync(), 'busy'); A.equal(h.vault.size, 0); A.ok(!h.data.has('ledger.json')); g.hook = null; ok(await h.sync()); A.equal(h.db().rows.length, 150) })
T('R5 建表前后崩溃:下次都能接上,不重复、不漏', async () => {
  const g = makeGithub(3), h = makeHost(g); h.crashAt = (w) => w === 'create'; err(await h.sync(), 'other'); A.ok(ledger(h).accounts[7].creating); h.crashAt = null; ok(await h.sync()); A.equal(h.db().rows.length, 3)
  const k = makeHost(g); let n = 0; k.crashAt = (w) => w === 'data:ledger.json' && ++n >= 2; err(await k.sync(), 'other'); k.crashAt = null; ok(await k.sync()); A.equal(k.db().rows.length, 3); A.equal(dbs(k).length, 1); A.ok(!ledger(k).accounts[7].creating)
})
T('加进表之前崩溃 / 没写进去:不算加过,下次补上', async () => { const { g, h } = await synced(); g.star('a/new'); h.dropWrite = true; err(await h.sync(), 'write'); A.ok(!ledger(h).accounts[7].seen[1003]); h.dropWrite = false; ok(await h.sync()); A.ok(h.row(1003)) })
T('写到一半撞上用户的改动:两边都在', async () => { const { g, h } = await synced(); g.star('a/new'); g.stars[1].stargazers_count = 9; h.midWrite = () => { h.midWrite = null; h.cell(1000, 'use', '刚写的'); h.cell(1001, 'stars', 5) }; ok(await h.sync()); A.equal(h.row(1000).cells.use, '刚写的'); A.equal(h.row(1001).cells.stars, 5); A.ok(h.row(1003)) })
T('刚加的行当场被删:不再加回来', async () => { const { g, h } = await synced(); g.star('a/n1'); g.star('a/n2'); h.afterWrite = () => { h.afterWrite = null; h.user((d) => { d.rows = d.rows.filter((r) => r.id !== 'gh-1003') }) }; ok(await h.sync()); ok(await h.sync()); A.equal(h.row(1003), undefined); A.ok(h.row(1004)) })
T('表文件坏了:不动它', async () => { const { h } = await synced(); h.vault.set(h.file, '{"rows":'); err(await h.sync(), 'corrupt'); A.equal(h.vault.get(h.file), '{"rows":') })
T('R7 私有仓库缺省不进表,名字也不进记录;打开开关才写;换成看不见它的 Token 不误标', async () => {
  const g = makeGithub(2), s = g.star('secret/plan', { private: true }), h = makeHost(g); ok(await h.sync()); A.ok(![...h.vault.values(), ...h.data.values()].join().includes('secret')); A.ok(!ledger(h).accounts[7].seen[s.id])
  h.ls.set('plugin.github.priv', 'true'); ok(await h.sync()); A.equal(h.row(s.id).cells.title, 'secret/plan'); h.ls.set('plugin.github.priv', 'false'); s.stargazers_count = 1; ok(await h.sync()); A.notEqual(h.row(s.id).cells.stars, 1)
  g.unstar(s.id); ok(await h.sync()); A.equal(h.row(s.id).cells.state, '收藏中')
})
T('R7 Token 和 GitHub 内容不出现在记录、状态、提示里', async () => {
  const { g, h } = await synced(); g.offline = true; await h.sync(); const seen = [...h.vault.values(), ...h.data.values(), ...h.appData.values(), ...h.ls.values(), JSON.stringify(h.notes)].join('\n')
  A.ok(!seen.includes('github_pat')); A.ok(!seen.includes('secret.example')); A.ok(![...h.data.values(), ...h.ls.values()].join().includes('repo-1'))
})
T('换了账号:各有各的表,互不改动;换回来接着用原来的', async () => {
  const { g, h } = await synced(); const first = h.vault.get(h.file), old = g.stars; g.me = { id: 8, login: 'work' }; g.stars = []; g.star('w/one'); ok(await h.sync())
  A.equal(h.vault.get(h.file), first); A.equal(h.db('Plugins/github/星标 @work.db').rows.length, 1); g.me = { id: 7, login: 'octo-demo' }; g.stars = old; ok(await h.sync()); A.equal(dbs(h).length, 2); A.equal(h.vault.get(h.file), first)
})
T('Token 失效:说人话,不重试;断网重试三次', async () => { const { g, h } = await synced(); g.token = 'other'; const n = g.calls.length; err(await h.sync(), 'auth'); A.equal(g.calls.length, n + 1); A.match(h.notes[0].m, /不认这枚 Token/); g.token = 'github_pat_TEST'; g.offline = true; const m = g.calls.length; err(await h.sync(), 'offline'); A.equal(g.calls.length, m + 3) })
T('没填 Token 自动不出声;钥匙串锁着不等于没填', async () => { const g = makeGithub(1), h = makeHost(g); h.secrets.clear(); const p = h.boot(); await sleep(10); const s = await h.idle(); p.stop(); A.equal(s.code, 'no_key'); A.equal(h.notes.length, 0); h.locked = true; err(await h.sync(), 'secret') })
T('限流:到点之前一个请求都不发;各种写法都认得', async () => {
  const { g, h } = await synced(); g.status = 403; g.headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) }; err(await h.sync(), 'limit'); g.status = 0; const n = g.calls.length; err(await h.sync(), 'limit'); A.equal(g.calls.length, n)
  h.ls.set('plugin.github.gate', String(Date.now() - 1)); ok(await h.sync())
  const L = (s, hd, m = '') => core.limitedUntil(s, hd, m, 1e12) - 1e12
  A.equal(L(429, { 'retry-after': '30' }), 30_000); A.equal(L(403, {}, 'You have exceeded a secondary rate limit'), 60_000); A.equal(L(429, {}), 60_000); A.ok(L(403, {}, 'Resource not accessible') < 0); A.ok(L(404, {}) < 0); A.equal(L(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(1e9 + 5) }), 6000)
})
T('没有权限和认不出的返回:各说各的,不写表', async () => { const { g, h } = await synced(); const before = h.vault.get(h.file); g.hook = (p) => (p === '/user/starred' ? { status: 403, data: { message: 'Resource not accessible by personal access token' } } : null); err(await h.sync(), 'denied'); for (const data of [{}, [{ x: 1 }]]) { g.hook = (p) => (p === '/user/starred' ? { status: 200, data } : null); err(await h.sync(), 'reply') } A.equal(h.vault.get(h.file), before) })
T('同步途中断开、换智库、关插件:停下,不写', async () => {
  for (const how of ['cut', 'vault', 'stop']) { const { g, h } = await synced(); g.star('a/new'); const before = h.vault.get(h.file); const p = h.boot(); await h.idle(); let hit = 0; g.hook = (path) => { if (path === '/user/starred' && !hit++) { if (how === 'cut') h.ls.set('plugin.github.cut', String(Date.now() + 5)); if (how === 'vault') h.root = '/other'; if (how === 'stop') p.stop() } return null }; p.ctx.commands['github.sync'].run(); await sleep(8); await h.idle(); await sleep(20); A.equal(hit, 1); A.equal(h.vault.get(h.file), before, how); if (how !== 'stop') p.stop() }
})
T('两个窗口同时开着:只跑一次', async () => { const g = makeGithub(3), h = makeHost(g), a = h.boot(), b = h.boot(); await sleep(10); await h.idle(); a.stop(); b.stop(); A.equal(g.calls.filter((c) => c.path === '/user/starred').length, 1); A.equal(dbs(h).length, 1) })
T('R4 行被删空了也认得出是自己的表:本机接着用,第二台电脑先问', async () => { const { g, h } = await synced(); h.user((d) => { d.rows = [] }); ok(await h.sync()); A.equal(h.db().rows.length, 0); h.data.clear(); A.equal((await h.sync()).ask.kind, 'adopt'); A.equal(dbs(h).length, 1); g.star('a/new') })
T('R4 找到几张都是自己建的:全列出来,用户选哪张就用哪张', async () => { const { g, h } = await synced(); const old = h.vault.get(h.file); h.vault.set('a.db', old); h.vault.set('b.db', old); h.vault.delete(h.file); g.star('a/new'); const s = await h.sync(); A.deepEqual([s.ask.now, s.ask.more], ['a.db', ['b.db']]); ok(await act(h, 0, 1)); A.ok(h.row(1003, 'b.db')); A.equal(h.vault.get('a.db'), old) })
T('GitHub 没说是不是私有:当私有的,不写', async () => { const g = makeGithub(2), h = makeHost(g); g.stars[0].private = undefined; ok(await h.sync()); A.equal(h.db().rows.length, 1) })
T('旧的一次还没跑完就换 Token:旧的作废,新的接着跑,不丢', async () => {
  const { g, h } = await synced(); g.star('a/new'); const p = h.boot(); await h.idle(); let now; const off = h.page.mount({ update: (x) => { now = x } }); await sleep(5); const find = (id) => now.groups.flatMap((x) => x.items).find((i) => i.id === id)
  let open, hit = 0; const old = g.request; g.request = async (u, i) => { if (u.includes('/user/starred') && !hit++) await new Promise((r) => { open = r }); return old(u, i) }
  p.ctx.commands['github.sync'].run(); while (!open) await sleep(2)
  find('who').buttons[0].onClick(); await find('token').button.onClick('github_pat_TEST'); await sleep(12); A.equal(h.row(1003), undefined); open(); await sleep(5); ok(await h.idle()); A.ok(h.row(1003)); off(); p.stop()
})
T('R6 待处理没查全:留着上次的列表;查到一半换 Token:旧的作废,用新的再查', async () => {
  const { g, h } = await synced(); const me = 'octo-demo'; g.item(1, 'pr', '甲', { review: [me] }); g.item(2, 'issue', '乙', { assign: [me] }); g.item(3, 'issue', '丙', { assign: [me] })
  const p = h.boot(); await h.idle(); let now; const off = h.page.mount({ update: (x) => { now = x } }); await sleep(5); const find = (id) => now.groups.flatMap((x) => x.items).find((i) => i.id === id)
  const again = async () => { find('who').buttons[0].onClick(); await find('token').button.onClick('github_pat_TEST') }, box = () => JSON.parse(h.appData.get('inbox.json')).items.length, err = () => JSON.parse(h.ls.get('plugin.github.box')).err
  await again(); await sleep(8); await h.idle(); A.equal(box(), 3); g.incomplete = 99; await again(); await sleep(8); await h.idle(); await sleep(30); A.equal(err().code, 'incomplete'); A.equal(box(), 3); g.incomplete = 0
  let open, hit = 0; const old = g.request; g.request = async (u, i) => { if (u.includes('/search/') && !hit++) await new Promise((r) => { open = r }); return old(u, i) }
  again(); while (!open) await sleep(2); await again(); g.item(4, 'issue', '丁', { assign: [me] }); open(); await sleep(20); await h.idle(); await sleep(10); A.equal(box(), 4); A.equal(err(), null); off(); p.stop()
})
T('设置窗口发来的请求,两个主窗口只有一个去做', async () => {
  const { g, h } = await synced(); const a = h.boot(), b = h.boot(), set = h.boot(); await h.idle(); h.opened.length = 0; set.ctx.commands['github.open'].run(); await sleep(40); A.deepEqual(h.opened, [h.file]); g.calls.length = 0
  g.star('a/new'); set.ctx.commands['github.sync'].run(); await sleep(8); ok(await h.idle()); A.equal(g.calls.filter((c) => c.path === '/user').length, 1); for (const x of [a, b, set]) x.stop()
})
/** 连着主 Token 的插件 + 设置页;另有组织 acme-lab(一条私有的、一条公开的)和一条自己的。 */
const withOrg = async (o = {}) => {
  const g = makeGithub(1), h = makeHost(g), me = 'octo-demo', p = await (async () => { ok(await h.sync()); return h.boot() })(); await h.idle()
  g.orgs.acme = { id: 90, login: 'acme-lab', token: 'github_pat_ACME', ...o }
  g.item(1, 'issue', '自己的', { assign: [me], updated_at: '2026-12-01T00:00:00Z' }); g.item(2, 'pr', '公司私有的', { repo: 'acme-lab/core', priv: true, review: [me] }); g.item(3, 'issue', '公司公开的', { repo: 'acme-lab/site', assign: [me], updated_at: '2026-12-02T00:00:00Z' })
  let now; const off = h.page.mount({ update: (x) => { now = x } }); await sleep(5)
  const find = (id) => now.groups.flatMap((x) => x.items).find((i) => i.id === id), done = async () => { await sleep(10); await h.idle(); await sleep(10) }
  const add = async (name = 'acme-lab', token = 'github_pat_ACME') => { find('org-add')?.buttons[0].onClick(); find('org-name')?.onChange(name); await find('org-token').button.onClick(token); await done() }
  // 换成同一枚主 Token = 再查一次列表
  const again = async () => { find('who').buttons[0].onClick(); await find('token').button.onClick(g.token); await done() }
  return { g, h, p, find, add, again, done, box: () => JSON.parse(h.appData.get('inbox.json')), saved: () => JSON.parse(h.secrets.get('orgs') || '{"list":[]}').list, end: () => { off(); p.stop() } }
}
const names = (b) => b.items.map((i) => [i.t, i.why, i.src || ''].join('/'))
T('组织:加一枚,私有的出现;公开的不重复;类里新的在前', async () => {
  const x = await withOrg(); await x.again(); A.deepEqual(names(x.box()), ['公司公开的/assign/', '自己的/assign/'])
  await x.add('https://github.com/ACME-lab/core'); A.deepEqual(names(x.box()), ['公司私有的/review/90', '公司公开的/assign/', '自己的/assign/']); A.match(x.find('org-90').desc, /^看得到私有仓库/); A.equal(x.find('org-token'), undefined)
  A.ok(x.g.calls.filter((c) => c.headers.Authorization.endsWith('ACME') && c.path.startsWith('/search')).every((c) => / org:acme-lab$/.test(c.q))); x.end()
})
T('组织:名字不对、别的账号的、不认的 Token 都不存', async () => {
  const x = await withOrg({ me: { id: 8, login: 'bob' } }); await x.add('bad name'); A.match(x.find('org-token').desc, /先填组织名/); await x.add('nobody'); A.match(x.find('org-token').desc, /@bob/)
  delete x.g.orgs.acme.me; await x.add('nobody'); A.match(x.find('org-token').desc, /找不到组织「nobody」/); await x.add('acme-lab', 'WRONG'); A.match(x.find('org-token').desc, /不认这枚/); A.deepEqual(x.saved(), []); await x.add(); A.equal(x.saved().length, 1); x.end()
})
T('组织:等管理员批准时照样存下并说明;批准后自己变成看得到', async () => {
  const x = await withOrg({ pending: true }); await x.add(); A.match(x.find('org-90').desc, /还看不到私有仓库/); A.equal(x.box().items.length, 2)
  x.g.orgs.acme.pending = false; await x.again(); A.match(x.find('org-90').desc, /^看得到/); A.equal(x.box().items.length, 3); x.end()
})
T('R6 组织那枚坏了、没查全:留着它上次的条目,别的照常更新;好了就恢复', async () => {
  const x = await withOrg(); await x.add(); const at = x.box().got[90]
  for (const set of [{ token: 'gone' }, { status: 422 }, { status: 403 }]) {
    const was = { token: 'github_pat_ACME', status: 0 }; Object.assign(x.g.orgs.acme, was, set); const n = x.box().items.length; x.g.item(50 + n, 'issue', '新的', { assign: ['octo-demo'] }); await x.again()
    const b = x.box(); A.equal(b.items.length, n + 1); A.ok(names(b).includes('公司私有的/review/90')); A.deepEqual(b.bad.map((y) => [y.login, y.at]), [['acme-lab', at]]); A.equal(JSON.parse(x.h.ls.get('plugin.github.box')).err, null); Object.assign(x.g.orgs.acme, was)
  }
  x.g.incomplete = 99; x.g.incompleteOrg = 'acme-lab'; await x.again(); await sleep(40); A.equal(x.box().bad[0].code, 'incomplete'); A.ok(names(x.box()).includes('公司私有的/review/90')); x.g.incomplete = 0
  x.g.items[1].state = 'closed'; await x.again(); A.deepEqual(x.box().bad, []); A.ok(!names(x.box()).includes('公司私有的/review/90')); x.end()
})
T('组织:存着的读不出来就停下,不当成没有,也不覆盖', async () => {
  const x = await withOrg(); await x.add(); const n = x.box().items.length; x.h.secrets.set('orgs', '{"v":1,"li'); await x.again(); A.equal(JSON.parse(x.h.ls.get('plugin.github.box')).err.code, 'orgs'); A.equal(x.box().items.length, n)
  x.g.orgs.b = { id: 91, login: 'b-lab', token: 'github_pat_B' }; await x.add('b-lab', 'github_pat_B'); A.equal(x.h.secrets.get('orgs'), '{"v":1,"li'); x.end()
})
T('组织:移除后条目和 Token 都没了,断网也一样;正在跑的星标同步不受影响', async () => {
  const x = await withOrg(); await x.add(); x.g.star('a/new'); let open; const old = x.g.request; x.g.request = async (u, i) => { if (u.includes('/user/starred') && !open) await new Promise((r) => { open = r }); return old(u, i) }
  x.p.ctx.commands['github.sync'].run(); while (!open) await sleep(2); x.g.hook = (p) => (p.startsWith('/search') ? { status: 500 } : null)
  await x.find('org-90').buttons[1].onClick(); await sleep(20); A.ok(!names(x.box()).some((n) => n.startsWith('公司私有的'))); A.ok(!x.h.secrets.has('orgs')); A.equal(x.find('org-90'), undefined); open(); await x.done(); ok(x.h.status()); A.ok(x.h.row(1001)); x.end()
})
T('组织:查到一半移除,它的条目不会又写回去', async () => {
  const x = await withOrg(); await x.add(); let open, armed = true; const old = x.g.request
  x.g.request = async (u, i) => { const r = await old(u, i); if (armed && i.headers.Authorization.endsWith('ACME') && u.includes('/search/')) { armed = false; await new Promise((go) => { open = go }) } return r }
  const run = x.again(); while (!open) await sleep(2); const cut = x.find('org-90')?.buttons[1].onClick(); await cut; open(); await run; await x.done(); A.ok(!names(x.box()).some((n) => n.endsWith('/90')), names(x.box()).join()); x.end()
})
T('组织:查到的正在写盘时移除、之后断网:盘上也没有它的条目', async () => {
  const x = await withOrg(); await x.add(); let open; x.h.slowWrite = (p) => (p === 'inbox.json' && !open ? new Promise((r) => { open = r }) : null)
  const run = x.again(); while (!open) await sleep(2); x.g.hook = (p) => (p.startsWith('/search') ? { status: 500 } : null); const cut = x.find('org-90').buttons[1].onClick(); await sleep(20); open(); await cut; await run; await x.done()
  A.ok(!names(x.box()).some((n) => n.endsWith('/90')), names(x.box()).join()); A.equal(x.box().items.length, 2); x.end()
})
T('组织:存着的读不出来时不换账号;换同一个账号的照常', async () => {
  const x = await withOrg(); await x.add(); x.h.secrets.set('orgs', '坏'); x.g.me = { id: 8, login: 'bob' }; const old = x.g.token; x.find('who').buttons[0].onClick(); x.g.token = 'github_pat_BOB'; await x.find('token').button.onClick('github_pat_BOB'); await x.done()
  A.match(x.find('token').desc, /组织 Token 读不出来/); A.equal(x.h.secrets.get('token'), old); A.equal(JSON.parse(x.h.ls.get('plugin.github.conn')).login, 'octo-demo')
  x.g.me = { id: 7, login: 'octo-demo' }; await x.find('token').button.onClick('github_pat_BOB'); await x.done(); A.equal(x.h.secrets.get('token'), 'github_pat_BOB'); x.end()
})
T('组织:断开全删;换了账号,旧账号的也删并说明;换同一账号的都留着', async () => {
  const x = await withOrg(); await x.add(); await x.again(); A.equal(x.saved().length, 1); x.g.me = { id: 8, login: 'bob' }; await x.again(); A.ok(!x.h.secrets.has('orgs')); A.match(x.find('who').desc, /^换了账号/); A.equal(x.find('org-90'), undefined)
  await x.add(); A.equal(x.saved().length, 1); await x.find('who').buttons[1].onClick(); A.equal(x.h.secrets.size, 0); A.equal(x.h.ls.get('plugin.github.orgs'), undefined); x.end()
})
T('R7 组织的 Token 只在加密存储里;换一枚不多出一个;最多 8 个', async () => {
  const x = await withOrg(); await x.add(); x.g.orgs.acme.token = 'github_pat_ACME2'; x.find('org-90').buttons[0].onClick(); A.equal(x.find('org-name'), undefined); await x.find('org-token').button.onClick('github_pat_ACME2'); await x.done(); A.deepEqual(x.saved().map((o) => o.token), ['github_pat_ACME2'])
  A.ok(![...x.h.ls.values(), ...x.h.vault.values(), ...x.h.data.values(), ...x.h.appData.values(), JSON.stringify(x.h.notes)].some((v) => v.includes('github_pat_')))
  for (let i = 0; i < 7; i++) { x.g.orgs[i] = { id: 100 + i, login: `o${i}`, token: `github_pat_o${i}` }; await x.add(`o${i}`, `github_pat_o${i}`) } A.equal(x.saved().length, 8); A.deepEqual(x.find('org-add').buttons, []); x.end()
})
T('组织名、预填链接:不要星标,名称不超过 40 字', () => {
  for (const [a, b] of [['acme-lab', 'acme-lab'], [' @Acme ', 'Acme'], ['https://github.com/acme/x', 'acme'], ['github.com/orgs/acme/people', 'acme'], ['', ''], ['a b', ''], ['-a', ''], ['old-', 'old-'], ['a_b', ''], ['a/../b', 'a']]) A.equal(core.orgName(a), b, a)
  const q = new URL(core.newTokenUrl(true, 'a'.repeat(39))).searchParams; A.deepEqual([q.get('target_name'), q.get('starring'), q.get('issues'), q.get('pull_requests'), q.get('name').length], ['a'.repeat(39), null, 'read', 'read', 40])
})
T('没有星标:不建空表', async () => { const h = makeHost(makeGithub(0)); const s = await h.sync(); ok(s); A.equal(s.note, 'empty'); A.equal(h.vault.size, 0) })

const get = (g, now = Date.now) => core.client(g.request, g.token, { sleep: async () => {}, now, gate: { get: () => 0, set() {} } })
T('等我处理的:三类、去重、查询条件;没列完的说出来', async () => {
  const g = makeGithub(0), me = 'octo-demo'; g.item(1, 'pr', '请我看', { review: [me], assign: [me] }); g.item(2, 'issue', '指派', { assign: [me] }); g.item(3, 'pr', '我的', { who: me, draft: true }); g.item(4, 'issue', '关了的', { assign: [me], state: 'closed' }); g.item(5, 'issue', '无关')
  const r = await core.fetchInbox(get(g), me); A.deepEqual(r.items.map((i) => [i.n, i.why, i.kind]), [[1, 'review', 'pr'], [2, 'assign', 'issue'], [3, 'mine', 'pr']]); A.ok(r.whole); A.equal(r.more, 0); A.ok(r.items[2].draft)
  A.ok(g.calls.every((c) => /is:open/.test(c.q) && /archived:false/.test(c.q))); for (let i = 0; i < 130; i++) g.item(100 + i, 'issue', 'x', { assign: [me] }); A.equal((await core.fetchInbox(get(g), me)).more, 32)
  g.incomplete = 1; A.equal((await core.fetchInbox(get(g), me)).whole, false)
})
T('详情:评审按人取最后一次结论;评论取最后几条;读不到 PR 退回说明和评论', async () => {
  const g = makeGithub(0), it = g.item(9, 'pr', '标题', { review: ['octo-demo', 'ana'], body: '<!-- 模板 -->正文' }); it.reviews = [['ana', 'APPROVED'], ['bo', 'CHANGES_REQUESTED'], ['bo', 'APPROVED'], ['cy', 'CHANGES_REQUESTED'], ['cy', 'COMMENTED']].map(([login, state]) => ({ user: { login }, state })); it.comments = Array.from({ length: 23 }, (_, i) => ({ user: { login: 'u' }, created_at: '2026-01-01T00:00:00Z', body: `c${i}` }))
  const item = { repo: it.repo, n: 9, kind: 'pr' }, d = await core.fetchDetail(get(g), item)
  A.deepEqual(d.reviews, { ok: ['bo'], no: ['cy'], waiting: ['octo-demo', 'ana'] }); A.deepEqual(d.comments.map((c) => c.body), ['c20', 'c21', 'c22']); A.deepEqual([d.from, d.to, d.files, d.state], ['fix/x', 'main', 7, 'open']); A.equal(core.tidy(d.body), '正文')
  g.noPull = true; const p = await core.fetchDetail(get(g), item); A.ok(p.partial); A.equal(p.body, it.body); await A.rejects(core.fetchDetail(get(g), { ...item, n: 404 }), { code: 'absent' })
})
T('预填链接:缺省只有星标只读,加私有才多两项', () => { const a = new URL(core.newTokenUrl(false)).searchParams, b = new URL(core.newTokenUrl(true)).searchParams; A.deepEqual([a.get('starring'), a.get('issues'), a.get('expires_in'), b.get('issues'), b.get('pull_requests')], ['read', null, '90', 'read', 'read']); A.ok(!/write|contents/.test(core.newTokenUrl(true))); A.ok(a.get('name').length <= 40) })
T('账号信息:到期日、能不能写', async () => { const g = makeGithub(0); A.deepEqual(await core.whoami(get(g)), { uid: '7', login: 'octo-demo', writes: false, exp: 0 }); g.extraHead = { 'x-oauth-scopes': 'repo, gist', 'github-authentication-token-expiration': '2027-03-24 12:00:00 UTC' }; const w = await core.whoami(get(g)); A.ok(w.writes); A.equal(w.exp, Date.UTC(2027, 2, 24, 12)) })
T('设置页:错的 Token 不存;对的存下并开始同步;断开只删 Token', async () => {
  const g = makeGithub(2), h = makeHost(g); h.secrets.clear(); const p = h.boot(); await h.idle(); let now; const off = h.page.mount({ update: (x) => { now = x } }); await sleep(5)
  const find = (id) => now.groups.flatMap((x) => x.items).find((i) => i.id === id)
  await find('token').button.onClick('WRONG'); A.equal(h.secrets.size, 0); A.match(find('token').desc, /不认这枚/); await find('token').button.onClick(' github_pat_TEST '); A.equal(h.secrets.get('token'), 'github_pat_TEST'); await sleep(8); await h.idle(); A.ok(h.vault.has(h.file)); A.equal(find('who').title, '已连接 @octo-demo')
  await find('who').buttons[1].onClick(); A.equal(h.secrets.size, 0); A.ok(h.vault.has(h.file)); A.ok(find('token')); A.ok(!h.appData.has('inbox.json')); off(); p.stop()
})
T('「星标」标签:没连接去连接;有表就换成它;看不见时不抢', async () => {
  const g = makeGithub(2), h = makeHost(g); h.secrets.clear(); const p = h.boot(); await h.idle(); let seen = false; const el = { isConnected: true, getClientRects: () => (seen ? [1] : []) }
  const a = h.views.stars.mount(el, { surface: 'main' }); await sleep(8); A.equal(el.empty.title, '还没有连接 GitHub'); el.empty.action.run(); A.deepEqual(h.opened, ['settings:plugin-settings']); h.secrets.set('token', g.token); p.ctx.commands['github.sync'].run(); await sleep(8); await h.idle(); await sleep(8); A.equal(el.empty.action.label, '打开收藏表'); A.equal(h.opened.length, 1); a()
  seen = true; const b = h.views.stars.mount(el, { surface: 'main' }); await sleep(8); A.equal(h.opened.at(-1), h.file); b(); p.stop()
})
T('manifest:域名、能力、双语齐;代码里没有写 GitHub 的方法', () => { const m = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url))); A.deepEqual([m.id, m.network, m.capabilities], ['github', ['api.github.com'], ['databases']]); A.ok(m.descriptionEn && m.onboarding.en); A.ok(!/method: '(POST|PUT|PATCH|DELETE)'/.test(SRC)) })

/** 点设置页里待确认那一行的第 i 个按钮。 */
async function act(h, i, n = 0) {
  const p = h.boot(); let now; const off = h.page.mount({ update: (x) => { now = x } }); await sleep(5)
  now.groups.find((g) => g.id === 'ask').items[n].buttons[i].onClick(); await sleep(8); const s = await h.idle(); off(); p.stop(); return s
}
let bad = 0, ran = 0
for (const [name, fn] of all) { if (only && !name.includes(only)) continue; ran++; try { await fn(); console.log('ok  ', name) } catch (e) { bad++; console.log('FAIL', name, '\n     ', String(e.stack || e).split('\n').slice(0, 7).join('\n      ')) } }
console.log(bad ? `${bad} / ${ran} 没过` : `${ran} 项全过`)
process.exit(bad ? 1 : 0)
