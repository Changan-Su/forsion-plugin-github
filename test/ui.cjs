/**
 * 真界面台架:隔离的 Forsion(临时 home + 临时智库)里装上真的 main.js,网络换成假 GitHub,别的都是真的
 * (系统加密存储、设置窗口、多维表、落盘)。
 *   GENESIS_DESKTOP=<已构建的 desktop 检出> node test/ui.cjs [main|org|size|net]
 * main = 从没连接走到各种出错;org = 加公司组织、看它的私有 PR、那枚 Token 失效、移除;size = 3000 个星标的耗时;net = 不换网络,用公开接口和乱写的 Token 核对真的 ctx.net。截图写进 .raw/。
 * 要占 GUI 锁,在 Forsion 仓里用 .claude/skills/forsion-demo/scripts/locked-run.cjs 跑。
 */
const fs = require('fs'), path = require('path')
const REPO = path.join(__dirname, '..')
const { open } = require(path.join(REPO, '../../.claude/skills/forsion-demo/scripts/shoot-lib.cjs'))
const SIZE = process.argv[2] === 'size', NET = process.argv[2] === 'net', ORG = process.argv[2] === 'org'
let vault, home, failed = 0
const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d === '' ? '' : '  | ' + d}`) }
const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v } catch { /* 还没好 */ } if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)) } }
// 每个窗口各有一份假 GitHub,要改的东西(断网、换 Token、加星标)经 localStorage 的 fake 传,几个窗口看到的一样
const PRELUDE = `
${fs.readFileSync(path.join(__dirname, 'fake-github.js'), 'utf8')}
const g = makeGithub(0)
const DEMO = [['octo-notes/editor', '本地优先的笔记编辑器'], ['octo-notes/canvas', '无限画布组件'], ['lin-demo/tiny-queue', 'A tiny job queue'], ['acme-lab/charts', '写在 Markdown 里的图表'], ['acme-lab/voice', '离线语音转文字'], ['ana-demo/dotfiles', null], ['octo-notes/sync', '基于 CRDT 的同步'], ['acme-lab/an-unusually-long-repository-name-for-layout', '名字特别长的仓库']]
for (let i = 0; i < ${SIZE ? 3000 : 8}; i++) g.star(...(i < 8 ? [DEMO[i][0], { description: DEMO[i][1] }] : ['bulk/repo-' + i]))
const me = 'octo-demo', c = (login, body) => ({ user: { login }, created_at: new Date(Date.now() - 7200_000).toISOString(), body })
const BODY = '<!-- 请先读贡献指南 -->\\n## 改了什么\\n\\n在表格里输入时光标不再跳到行首。\\n\\n- 只在**内容真的变了**时重画\\n- 补了一条 \`table.test.ts\`\\n\\n\`\`\`ts\\nif (same(a, b)) return\\n\`\`\`\\n\\n<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>'
g.item(482, 'pr', '修正表格里输入时光标跳走', { review: [me, 'ana-demo'], body: BODY, reviews: [{ user: { login: 'bo-demo' }, state: 'APPROVED' }], comments: [c('bo-demo', '看过了,没问题。'), c('lin-demo', '补了测试。')] })
g.item(77, 'pr', '画布支持框选', { repo: 'octo-notes/canvas', review: [me] })
g.item(311, 'issue', '导出 PDF 时中文标点被截断', { assign: [me], who: 'ana-demo' })
g.item(12, 'pr', '同步时跳过没变的文件', { repo: 'octo-notes/sync', who: me, draft: true })
g.item(9, 'issue', '一个标题特别长的 Issue:在很窄的窗口里也要能完整读到,不能把右边的时间挤出去,也不能横着滚 averyveryverylongwordwithoutanyspaces', { assign: [me] })
if (${ORG}) { g.orgs.acme = { id: 90, login: 'acme-lab', token: 'github_pat_ACME' }; g.item(58, 'pr', '结算页改成分步填写', { repo: 'acme-lab/checkout', priv: true, review: [me], body: '公司内部的说明', comments: [c('ana-demo', '只有组织那枚看得到这句。')] }); g.item(6, 'issue', '图表图例换行', { repo: 'acme-lab/charts', assign: [me] }) }
const added = new Set()
const shared = async (url, init) => {
  const f = JSON.parse(localStorage.getItem('fake') || '{}')
  Object.assign(g, { offline: !!f.offline, status: f.status || 0, headers: f.headers || {}, token: f.token || 'github_pat_TEST', noPull: !!f.noPull })
  if (g.orgs.acme) Object.assign(g.orgs.acme, { pending: !!f.pending, token: f.acme || 'github_pat_ACME' })
  for (const n of f.add || []) if (!added.has(n)) { added.add(n); g.star(n) }
  for (const s of g.stars) if (f.stars && f.stars[s.full_name]) s.stargazers_count = f.stars[s.full_name]
  for (const n of f.drop || []) g.stars = g.stars.filter((s) => s.full_name !== n)
  return g.request(url, init)
}
const T = (window.__github = { real: ctx, g, commands: {} })
ctx = Object.create(ctx, { ${NET ? '' : 'net: { value: { request: shared } },'} registerCommand: { value: (x) => { T.commands[x.id] = x; return T.real.registerCommand(x) } } })
`
const seed = (x) => {
  vault = x.vault; home = x.home
  const d = path.join(home, 'plugins/github'); fs.mkdirSync(d, { recursive: true })
  for (const f of ['manifest.json', 'icon.png', 'icon.svg']) fs.copyFileSync(path.join(REPO, f), path.join(d, f))
  fs.cpSync(path.join(REPO, 'spaces'), path.join(d, 'spaces'), { recursive: true })
  fs.writeFileSync(path.join(d, 'main.js'), PRELUDE + fs.readFileSync(path.join(REPO, 'main.js'), 'utf8'))
}
const file = () => path.join(vault, 'Plugins/github/星标.db')
const rows = () => JSON.parse(fs.readFileSync(file(), 'utf8')).rows
const row = (name) => rows().find((r) => r.cells.title === name)
const raw = (n) => path.join(REPO, '.raw', n + '.png')

;(async () => {
  const s = await open({ dir: REPO, tag: `github-${process.argv[2] || 'main'}`, space: 'amadeus', beforeLaunch: seed, settle: 900 })
  const { win, app } = s
  win.setDefaultTimeout(8000)
  const st = () => s.ev(() => JSON.parse(localStorage.getItem('plugin.github.status') || '{}'))
  const fake = (o) => s.ev((o) => localStorage.setItem('fake', JSON.stringify(o)), o)
  const run = (id) => s.ev((id) => window.__github.commands[id].run(), id)
  const sync = async () => { const at = (await st()).at || 0; await run('github.sync'); await until(async () => { const x = await st(); return x.phase !== 'running' && (x.phase !== 'ok' || x.at > at) }, 60000); return st() }
  const space = () => win.locator('button[aria-label="GitHub"]').first().click()
  const tab = async (name) => { await win.getByText(name, { exact: true }).first().click(); await s.sleep(900) }
  const settings = async () => {
    await s.ev(() => window.__github.real.app.openSettings('plugin-settings'))
    const sp = await until(async () => { for (const p of app.windows()) if (p !== win && await p.locator('.settings-main').count().catch(() => 0)) return p })
    if (!sp) throw new Error('设置窗口没开出来')
    sp.setDefaultTimeout(8000); await sp.locator('.settings-nav').getByText('GitHub', { exact: true }).first().click(); await s.sleep(700); return sp
  }
  const overflow = () => s.ev(() => [...document.querySelectorAll('.ghx')].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).length)
  const warnAs = async (o, text, name) => { await fake(o); await win.getByRole('button', { name: '立即刷新' }).click(); check(`${name}:说清楚,列表还在`, await until(async () => await win.getByText(text).count() && await win.locator('.ghx-row').count() === 5, 12000)); await s.shot(name) }
  try {
    await until(() => s.ev(() => !!window.__github))
    if (NET) {
      const { core } = await import('./fake-host.mjs')
      const call = (path, headers) => s.ev(async ([path, headers]) => { const r = await window.__github.real.net.request('https://api.github.com' + path, { method: 'GET', timeoutMs: 30000, headers }); return { status: r.status, headers: { ...r.headers }, n: [].concat(r.json()).length } }, [path, headers])
      const base = { Accept: 'application/vnd.github.star+json', 'X-GitHub-Api-Version': '2022-11-28' }
      const a = await call('/users/octocat/starred?per_page=1&page=1', base); console.log('NOTE ', JSON.stringify({ status: a.status, n: a.n, keys: Object.keys(a.headers).filter((k) => /link|ratelimit|retry/i.test(k)) }))
      check('真网络:请求头送到了,回 200', a.status === 200); check('真网络:认得出还有下一页', core.hasNext(a.headers), a.headers.link); check('真网络:限流头是小写键', a.headers['x-ratelimit-remaining'] !== undefined && a.headers['x-ratelimit-reset'] !== undefined)
      const sp = await settings(); await sp.locator('input[type="password"]').fill('github_pat_NOT_A_REAL_TOKEN'); await sp.getByRole('button', { name: '连接', exact: true }).last().click()
      check('真网络:乱写的 Token 回 401,说不认', await until(() => sp.getByText('GitHub 不认这枚 Token').count(), 20000)); return
    }
    // ── 没连接
    await space(); check('没连接时说明缺什么', await until(() => win.getByText('还没有连接 GitHub').count(), 8000)); await s.sleep(500); if (!SIZE) await s.shot('empty')
    check('没填 Token 时不建表', !fs.existsSync(file()))
    let sp = await settings()
    if (!SIZE && !ORG) {
      await sp.screenshot({ path: raw('settings-empty') })
      await sp.evaluate(() => { window.open = (u) => { window.__opened = u } })
      await sp.getByRole('button', { name: '去 GitHub 新建' }).click(); const pub = new URL(await sp.evaluate(() => window.__opened)); check('缺省的预填链接只要星标', pub.pathname === '/settings/personal-access-tokens/new' && pub.searchParams.get('starring') === 'read' && !pub.searchParams.has('issues'))
      await sp.getByText('加上私有的', { exact: true }).click(); await s.sleep(300); await sp.getByRole('button', { name: '去 GitHub 新建' }).click(); check('选加上私有的,多两项只读', new URL(await sp.evaluate(() => window.__opened)).searchParams.get('pull_requests') === 'read')
      await sp.locator('input[type="password"]').fill('WRONG'); await sp.getByRole('button', { name: '连接', exact: true }).last().click(); check('错的 Token 说人话,不保存', await until(() => sp.getByText('GitHub 不认这枚 Token').count(), 6000)); await sp.screenshot({ path: raw('settings-bad') })
    }
    // ── 连接,建表
    await sp.locator('input[type="password"]').fill('github_pat_TEST'); const t0 = Date.now(); await sp.getByRole('button', { name: '连接', exact: true }).last().click()
    await until(() => sp.getByText('已连接 @octo-demo').count(), 8000); if (!SIZE && !ORG) await sp.close()
    check('收藏表建出来了(中途关掉设置窗口)', await until(async () => fs.existsSync(file()) && (await st()).phase === 'ok', 90000), `${Date.now() - t0}ms,${rows().length} 行,${(fs.statSync(file()).size / 1024).toFixed(0)} KB`)
    if (SIZE) {
      await sp.close(); await s.sleep(500); const t1 = Date.now(); await run('github.open'); await win.waitForSelector('[data-row]', { timeout: 30000 }); console.log(`NOTE  打开 3000 行的表 ${Date.now() - t1}ms(含 700ms 的窗口应答等待)`); await s.sleep(800); await s.shot('size-table')
      const box = await win.locator('[data-row]').first().boundingBox(); await win.mouse.move(box.x + 300, box.y + 20)
      const gaps = []; for (let i = 0; i < 30; i++) { await win.mouse.wheel(0, 900); gaps.push(await s.ev(() => new Promise((r) => { const a = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - a))) }))) }
      gaps.sort((a, b) => a - b); console.log(`NOTE  滚动两帧 中位 ${gaps[15].toFixed(0)}ms 最慢 ${gaps[29].toFixed(0)}ms`)
      const all = Object.fromEntries(Array.from({ length: 2992 }, (_, i) => [`bulk/repo-${i + 8}`, 7])); await fake({ add: ['a/new-one'], stars: all })
      const t2 = Date.now(), at0 = (await st()).at; await run('github.sync'); let worst = 0
      await until(async () => { const a = Date.now(); const x = await st(); worst = Math.max(worst, Date.now() - a); return x.phase === 'ok' && x.at > at0 }, 60000)
      check('3000 行都变一次再同步', !!row('a/new-one') && rows().filter((r) => r.cells.stars === 7).length === 2992, `${Date.now() - t2}ms,界面最长卡 ${worst}ms`)
      return
    }
    if (ORG) {
      const add = sp.getByRole('button', { name: '添加', exact: true }), get = sp.getByRole('button', { name: '去 GitHub 新建' }), token = sp.locator('input[type="password"]'), save = sp.getByRole('button', { name: '连接', exact: true }).last()
      await space(); check('加组织之前没有公司私有的', await until(async () => await win.locator('.ghx-row').count() === 6, 12000)); await s.shot('org-before')
      await sp.evaluate(() => { window.open = (u) => { window.__opened = u }; window.confirm = (m) => { window.__asked = m; return true } })
      await add.scrollIntoViewIfNeeded(); await sp.screenshot({ path: raw('org-add') }); await add.click(); await get.click(); check('没填组织名先提醒,不打开网页', await until(() => sp.getByText('先填组织名').count(), 4000) && !(await sp.evaluate(() => window.__opened)))
      await sp.getByPlaceholder('acme-lab').fill('https://github.com/acme-lab'); await get.click(); const q = new URL(await sp.evaluate(() => window.__opened)).searchParams; check('预填链接归这个组织,不要星标', q.get('target_name') === 'acme-lab' && !q.has('starring') && q.get('pull_requests') === 'read')
      await token.fill('WRONG'); await save.click(); check('错的 Token 说人话,填过的组织名还在', await until(() => sp.getByText('GitHub 不认这枚 Token').count(), 6000) && await sp.getByPlaceholder('acme-lab').inputValue() !== ''); await sp.screenshot({ path: raw('org-form') })
      await fake({ pending: true }); await token.fill('github_pat_ACME'); await save.click(); check('等批准时照样连上,说明看不到', await until(() => sp.getByText('还看不到私有仓库').count(), 8000)); await sp.screenshot({ path: raw('org-pending') })
      await fake({}); await win.getByRole('button', { name: '立即刷新' }).click(); check('批准后不用重填,私有 PR 出现,公开的不重复', await until(async () => await win.locator('.ghx-row').count() === 7, 12000)); check('设置窗口跟着变', await until(() => sp.getByText('看得到私有仓库。').count(), 5000)); await sp.screenshot({ path: raw('org-on') })
      const leak = require('child_process').spawnSync('grep', ['-rlE', 'github_pat_(TEST|ACME)', home, vault, '--exclude=main.js'], { encoding: 'utf8' }).stdout.trim(); check('两枚 Token 都不在任何文件里', !leak, leak)
      const row58 = win.locator('.ghx-row', { hasText: '分步填写' }); await row58.click(); check('私有 PR 的详情用组织那枚取到', await until(() => win.locator('.ghx-d').getByText('只有组织那枚看得到').count(), 8000)); await s.sleep(500); await s.shot('org-detail')
      await fake({ acme: 'gone' }); await win.getByRole('button', { name: '立即刷新' }).click(); check('组织那枚失效:点名说清楚,它的条目还在', await until(async () => await win.getByText('GitHub 不认 acme-lab 的 Token 了').count() && await win.locator('.ghx-row').count() === 7, 12000)); await s.sleep(400); await s.shot('org-bad')
      await s.ev(() => localStorage.setItem('forsion_theme_pref', 'dark')); await win.reload({ waitUntil: 'domcontentloaded' }); await until(() => s.ev(() => !!window.__github)); await s.sleep(1500); await space(); await until(() => win.locator('.ghx-warn').count(), 12000)
      await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows().sort((a, z) => z.getContentSize()[0] - a.getContentSize()[0])[0]; b.setMinimumSize(300, 300); b.setContentSize(720, 800) }); await s.sleep(900); await s.shot('org-bad-dark-narrow'); check('暗色窄窗不横着滚', await overflow() === 0)
      await fake({}); await row58.click(); await until(() => win.locator('.ghx-kv').count(), 8000); await sp.evaluate(() => { window.confirm = (m) => { window.__asked = m; return true } }); await sp.getByRole('button', { name: '移除' }).click(); check('移除先确认,然后条目和开着的详情一起收掉', await until(async () => await win.locator('.ghx-row').count() === 6 && await win.locator('.ghx-d').count() === 0, 12000) && (await sp.evaluate(() => window.__asked)).startsWith('移除 acme-lab')); check('提示也收掉', await until(async () => await win.locator('.ghx-warn').count() === 0, 5000)); await sp.screenshot({ path: raw('org-off') })
      return
    }
    const leak = require('child_process').spawnSync('grep', ['-rlE', 'github_pat_TEST', home, vault, '--exclude=main.js'], { encoding: 'utf8' }).stdout.trim(); check('Token 不在任何文件里', !leak, leak)
    // ── 等我处理的
    await space(); check('列表出来了', await until(async () => await win.locator('.ghx-row').count() === 5, 12000)); check('分三组', (await win.locator('.ghx h4').allInnerTexts()).join('|') === '请我评审 · 2|指派给我 · 2|我开的 · 1')
    await s.sleep(500); await s.shot('inbox')
    await win.locator('.ghx-row', { hasText: '光标跳走' }).click(); check('右侧详情出来了', await until(() => win.locator('.ghx-d').getByText('补了测试').count(), 8000)); await s.sleep(600)
    check('正文按 Markdown 显示,HTML 不执行', await s.ev(() => !!document.querySelector('.ghx-md pre, .ghx-md code') && !window.__pwned && !document.querySelector('.ghx-md script, .ghx-md [onerror]') && !document.querySelector('.ghx-d').innerText.includes('请先读贡献指南')))
    check('点过的那行标出来', await win.locator('.ghx-row[aria-pressed="true"]').count() === 1); await s.shot('detail')
    await win.locator('.ghx-row', { hasText: '跳过没变的' }).click(); await until(() => win.locator('.ghx-d h2', { hasText: '跳过没变的' }).count(), 5000); check('换一条,侧边只有一份', await win.locator('.ghx-d').count() === 1)
    // ── 真的暗色设置(存进设置再重开页面),窄窗
    await s.ev(() => localStorage.setItem('forsion_theme_pref', 'dark')); await win.reload({ waitUntil: 'domcontentloaded' }); await until(() => s.ev(() => !!window.__github)); await s.sleep(1500); await space(); await until(() => win.locator('.ghx-row').count(), 12000)
    check('设置里的暗色生效', await s.ev(() => document.documentElement.dataset.mode) === 'dark'); await win.locator('.ghx-row', { hasText: '光标跳走' }).click(); await s.sleep(1500); await s.shot('detail-dark')
    await tab('星标'); await until(() => win.locator('[data-row]').count(), 10000); await s.sleep(900); await s.shot('stars-dark')
    await s.ev(() => localStorage.setItem('forsion_theme_pref', 'light')); await win.reload({ waitUntil: 'domcontentloaded' }); await until(() => s.ev(() => !!window.__github)); await s.sleep(1500)
    const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows().sort((a, z) => z.getContentSize()[0] - a.getContentSize()[0])[0]; b.setMinimumSize(300, 300); b.setContentSize(w, h) }, [w, h])
    await space(); await until(() => win.locator('.ghx-row').count(), 12000); await size(720, 800); await s.sleep(900); await s.shot('inbox-narrow'); check('窄窗不横着滚', await overflow() === 0); await win.locator('.ghx-row', { hasText: '光标跳走' }).click(); await until(() => win.locator('.ghx-kv').count(), 6000); await s.sleep(700); await s.shot('detail-narrow'); check('窄窗开着详情,列表和详情都不横着滚', await overflow() === 0); await size(1512, 950); await s.sleep(700)
    // ── 出错
    await warnAs({ token: 'another' }, 'GitHub 不认这枚 Token 了', 'err-auth')
    await warnAs({ offline: true }, '连不上 GitHub', 'err-offline')
    await warnAs({ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 900) } }, 'GitHub 要求先等一等', 'err-limit')
    await fake({}); await s.ev(() => localStorage.removeItem('plugin.github.gate')); await win.getByRole('button', { name: '立即刷新' }).click(); check('恢复后提示自己收掉', await until(async () => await win.locator('.ghx-warn').count() === 0, 8000))
    // ── 开着仓库那一行打字时触发同步
    await run('github.open'); await until(() => win.locator('[data-row]').count(), 10000); await s.sleep(900); await s.shot('stars')
    const r1 = win.locator('[data-row]', { hasText: 'octo-notes/editor' }).first(); await r1.hover(); await r1.locator('.amx-db-rowopen').click({ force: true }); await win.waitForSelector('.amx-db-peek-body'); await s.sleep(1200)
    await win.locator('.amx-db-peek-body [contenteditable="true"]').first().click(); const words = 'the quick brown fox jumps over the lazy dog again and again'
    await fake({ stars: { 'octo-notes/editor': 4321 }, add: ['a/typed-while'], drop: ['ana-demo/dotfiles'] })
    const typing = win.keyboard.type(words, { delay: 90 }); await s.sleep(500); const syncing = sync(); await typing; const done = await syncing; await win.keyboard.type(' tail'); await s.sleep(1800); await s.shot('typing')
    check('边打字边同步:同步完成', done.phase === 'ok', JSON.stringify(done)); check('打的字一字不差,光标没跳', (row('octo-notes/editor').body || '').includes(words + ' tail'), row('octo-notes/editor').body)
    check('格子更新了,新行加了,取消的标了', row('octo-notes/editor').cells.stars === 4321 && !!row('a/typed-while') && row('ana-demo/dotfiles').cells.state === '已取消')
    await win.keyboard.press('Escape'); await s.sleep(600); const n = fs.readFileSync(file(), 'utf8'); await sync(); await s.sleep(900); check('再同步一次,文件不变', fs.readFileSync(file(), 'utf8') === n)
    // ── 表挪走了先问;断开
    fs.renameSync(file(), path.join(vault, '挪走的.db')); await s.sleep(1500); check('表挪走后先问', (await sync()).phase === 'ask' && !fs.existsSync(file())); await s.sleep(500); await s.shot('toast')
    sp = await settings(); await sp.screenshot({ path: raw('settings-ask') }); await sp.getByRole('button', { name: '用找到的这张' }).click(); check('接上找到的那张', await until(async () => (await st()).phase === 'ok', 15000) && !fs.existsSync(file())); await s.sleep(400); await sp.screenshot({ path: raw('settings-on') })
    await sp.evaluate(() => { window.confirm = (m) => { window.__asked = m; return true } }); await sp.getByRole('button', { name: '断开' }).first().click(); check('断开先确认', await until(() => sp.evaluate(() => (window.__asked || '').startsWith('断开 GitHub')), 5000)); check('断开后回到填 Token,表还在', await until(() => sp.locator('input[type="password"]').count(), 6000) && fs.existsSync(path.join(vault, '挪走的.db')))
  } catch (e) { failed++; console.log('FAIL', String(e).slice(0, 900)); await s.shot('fail').catch(() => {}) } finally {
    check('页面没有报错', !s.errors.length, s.errors.slice(0, 2).join(' '))
    await s.done(); console.log(failed ? `${failed} 项没过` : '全过'); process.exit(failed ? 1 : 0)
  }
})()
