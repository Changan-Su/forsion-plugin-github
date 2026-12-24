# GitHub

把 GitHub 的星标收进一张 Forsion 数据库，可以自己加标签、笔记和列；等你处理的 Issue 和 PR 单独列在一处，点一条在右侧看详情。只读，不往 GitHub 写任何东西。

> **接口未验证**：字段和权限按 GitHub 官方 REST 文档（2026-12-24 版）写，没有用真的 Token 跑过。

## 怎么用

1. 设置 → 插件设置 → GitHub，点「去 GitHub 新建」。打开的页面已经填好名称、有效期（90 天）和权限，拉到底点「Generate token」，复制。
2. 粘贴到「Token」，点「连接」。星标随即开始同步。
3. 要看公司组织的私有仓库，在「公司组织的私有仓库」里点「添加」，填组织名，再给它单独建一枚 Token。
4. 左侧图标「GitHub」是它的 Space：第一个标签是「等我处理的」，第二个是「星标」。

星标在打开 Forsion 时同步一次，之后每 24 小时一次；没成功的隔 1 小时再试。也可以点「立即同步」。「等我处理的」在你看着它时每 10 分钟查一次。需要桌面版 Forsion 2.14.3 以上；收藏表还要有本机智库。

## 要给 Token 什么权限

| 想看什么 | 权限（都是只读） |
|---|---|
| 星标，以及公开仓库里等你处理的 | Starring |
| 再加上你勾选的私有仓库里等你处理的 | Starring、Issues、Pull requests |
| 公司组织的私有仓库里等你处理的（每个组织另一枚） | Issues、Pull requests |

- 用的是细粒度 Token（fine-grained personal access token）。一枚只管一个账号或一个组织。
- 粘贴经典 Token 也能用。它要是带写权限，设置页会提醒；插件只发 GET 请求。
- CI 检查结果和通知不在细粒度 Token 能读的范围里，详情里只写「去 GitHub 看」。

## 公司组织的私有仓库

- 每个组织各填一枚 Token，最多 8 个组织：GitHub 的搜索每分钟限 30 次，每枚要查 3 次。
- 只取等你处理的 Issue 和 PR。组织私有仓库的星标取不到：「Starring」是账号权限，归组织的 Token 不能带。
- 你要是这个组织的成员。外部协作者用不了细粒度 Token；组织禁用了这种 Token 时，GitHub 的新建页也选不到它。
- 组织可能要管理员批准。批准之前也能连上，但只看得到公开的，设置页会写明；批准后不用重填。
- 必须是同一个 GitHub 账号建的 Token，别的账号的不收。
- 某个组织没查成时，留着它上次的条目，提示里写明是哪个组织，别的照常更新。
- 移除组织会删掉它的 Token 和它的条目。断开连接会删掉全部 Token；换成另一个账号时，原来那个账号的组织 Token 也会删掉。

## 同步的规矩

- 单元格只有还是插件上次写的值时才更新。你改过的、清空的、自己加的列、标签和行里的笔记都不碰。
- 你删掉的行不再加回来。
- 取消星标的仓库留在表里，只把「在 GitHub」改成「已取消」。要全部翻完、再翻一遍仍然没有，才算取消；中途失败一格不改。
- 收藏表被挪走、改名或删掉时先问你，不会另建一张。第二台电脑第一次同步，先问要不要接上现有的表。
- 第一次同步全部取到了才建表。
- 私有仓库缺省不写进收藏表，设置页有开关。
- 「等我处理的」没查成或没查全时留着上次的列表，写明几点查到的。
- 换一个账号的 Token，会另建那个账号的收藏表，原来的不动。
- 同一时刻最多发 3 个请求。断网和 GitHub 出错时各重试两次；被限流后，到 GitHub 说的时间之前一个请求都不发。

## 数据放在哪

| 内容 | 位置 |
|---|---|
| 收藏表 | 智库里的插件工作文件夹，缺省 `Plugins/github/星标.db` |
| 已同步记录 `ledger.json` | 插件数据文件夹（按智库分），不跟着云同步。只有账号编号、用户名、表的位置和仓库编号，没有仓库名 |
| 上次查到的「等我处理的」`inbox.json` | 插件数据文件夹。有标题和仓库名，断开连接时删掉 |
| Token（包括组织的） | 系统的加密存储。不进智库、记录和日志 |

行里有一个隐藏的 `_gh`，记着插件上次写的值的指纹，用来认出哪些格子你改过。插件只向 `api.github.com` 发请求；新建 Token 和「在 GitHub 打开」用浏览器打开 `github.com`。

插件由第三方制作，不是 GitHub 官方出品。

## English

Keeps your GitHub stars in a Forsion database where you can add your own tags, notes and columns, and lists the issues and pull requests waiting on you in one place. Read-only: nothing is written to GitHub.

> **Not verified against the live API yet.** Fields and permissions follow GitHub's REST documentation as of 2026-12-24.

1. Settings → Plugin settings → GitHub: choose "Create on GitHub". The page opens with the name, a 90-day expiry and the permissions filled in. Choose "Generate token" at the bottom and copy it.
2. Paste it under Token and press Connect.
3. The GitHub icon on the left opens two tabs: what is waiting on you, and your stars.

The default token only needs Starring (read-only). To include private repositories you pick, add Issues and Pull requests (read-only). For a company's private repositories, add the organization under "Private company repositories" with its own token (up to 8). It only covers issues and pull requests waiting on you, needs you to be a member, and may need an admin's approval; until then only public items are visible. If one organization can't be checked, its previous items stay and the others still update. Stars sync when Forsion opens and then every 24 hours; the waiting list is checked every 10 minutes while you are looking at it. Cells you changed, columns you added, tags and notes are never overwritten, and rows you delete are not added back. A repository you unstar stays in the table, marked as unstarred, once two complete passes agree it is gone. The table is created only after every star has been fetched, and if it is later moved, renamed or deleted, the plugin asks before doing anything. Private repositories are left out of the table unless you turn them on. If a check fails or comes back incomplete, the previous waiting list stays with its time; after a rate limit, nothing is sent until the time GitHub gives. The token is kept in your computer's encrypted storage. Requires Forsion 2.14.3 or later on desktop; the stars table needs a local vault.

This is an unofficial third-party plugin.

## 开发

```bash
node check.mjs            # 单测：假 GitHub + 假宿主，跑真的 main.js
node test/ui.cjs main     # 真界面台架，要先设 GENESIS_DESKTOP 指向一份构建好的 desktop
node test/ui.cjs org      # 加公司组织、那枚失效、移除
node test/ui.cjs size     # 3000 个星标的耗时
node test/ui.cjs net      # 不换网络，用公开接口和乱写的 Token 核对真的网络通道
sh install.sh dev         # 装进 ~/.forsion-dev
```

`main.js` 里 `/* @@HOST */` 之前是纯函数，之后接宿主。`test/fake-github.js` 的内容全是编的，不要放真实账号的数据。
