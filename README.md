# DevRel

<!-- readmeter:views -->
![README](https://github.com/LIghtJUNction/gh-readmeter/releases/download/portfolio-readmeters/repo-1487658145.gif)![README views (estimated)](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.github.com%2Frepos%2FLIghtJUNction%2Fgh-readmeter%2Freleases%2Fassets%2F872157118&query=%24.download_count&label=README%20%E6%9F%A5%E7%9C%8B%E6%AC%A1%E6%95%B0%EF%BC%88%E4%BC%B0%E7%AE%97%EF%BC%89&style=flat-square&labelColor=24292f&color=087f70)
<!-- /readmeter:views -->

DevRel 将 GitHub 公开账号资料保存为可持续更新的 JSON 索引，供 LMM API 的开发者目录搜索和展示。它从全局账号列表的 `since=0` 开始枚举，用稳定的 GitHub 数字 ID 补全和刷新资料。结果按账号 ID 顺序呈现，展示 GitHub 返回的原始指标。

项目使用 Node.js 22 及以上版本和标准库。源码、同步游标和索引目录保存在本仓库；GitHub Actions 每小时采集一个有明确请求预算的批次，并发布 JSON。

- 数据入口：[manifest.json](https://lightjunction.github.io/devrel/manifest.json)
- 控制台入口：[LMM API DevRel](https://api.lmm.best/devrel)
- 数据协议：[PROTOCOL.md](PROTOCOL.md)
- 软件许可：[AGPL-3.0-or-later](LICENSE)

## 数据从哪里来

采集器只调用 GitHub 的公开账号接口。`GET /users?since=...` 返回按注册顺序排列的个人与组织账号；`GET /user/{account_id}` 使用稳定 ID 读取公开资料。因此，改名后的账号继续使用同一条记录，原用户名被其他人使用也不会覆盖旧账号。[GitHub Users API](https://docs.github.com/en/rest/users/users)

| 数据 | 保存的字段 |
| --- | --- |
| 账号 | `id`、`login`、`type`、头像及 GitHub 地址 |
| 公开资料 | `name`、`bio`、`company`、`location`、`blog` |
| 原始数量 | `public_repos`、`public_gists`、`followers`、`following` |
| GitHub 时间 | `created_at`、`updated_at` |
| 采集元数据 | 资料状态、来源 URL、检查时间、内容取得时间、ETag |

尚未补全的字段保存为 `null`。一个待同步账号的粉丝数未知，不会被填成 `0`。当前数据协议不推断技能、工作意愿、开发者能力或所在地区；公司和地区保持用户在 GitHub 公开填写的文字。

用户名同样保留 API 原文，包括 `up_the_irons` 这类带下划线的历史账号和带 `[bot]` 后缀的机器人账号。采集校验接受这些公开历史值，并继续限制长度和可用字符。

## 同步与发布

```mermaid
flowchart TD
    A["GitHub 公开账号 API"] --> B["增量枚举、补全和刷新"]
    B --> C["Git 数据检查点"]
    C --> D["JSON 发布器"]
    D --> E["GitHub Pages JSON"]
    D --> F["同仓库 Release JSON 资产"]
    E --> G["LMM API 搜索与资料页"]
    F --> G
```

同步分为三个独立进度。发现游标持续获取后续账号；补全游标处理已经发现的资料；刷新游标按 ID 轮转检查旧资料。另一个对账游标从旧区间重新枚举，补充重新可见的账号。`bootstrap_logins` 只优先读取指定账号，默认包含 `LIghtJUNction`，不会改变全局发现游标。

每个成功批次把账号、受影响的索引和游标一起保存。临时文件日志支持进程中断后完成同一个检查点。工作流随后一次提交有效的数据状态；即使后续请求失败，已经保存的账号和游标仍会推送，失败步骤也会让该次工作流报告失败。

资料刷新使用 ETag。`304` 更新检查时间并保留已保存的内容；`404` 标记当前资料不可访问，保留最后取得的公开资料。GitHub 的部分企业托管账号也可能对无权访问的请求返回 `404`，所以该状态不会被解释为“账号已删除”。`403`、`429`、网络错误和服务端错误保留当前进度，记录重试时间；到期前再次启动也不会继续请求。[GitHub Users API](https://docs.github.com/en/rest/users/users)

默认工作流在每小时 UTC 第 17 分钟触发。调度实际开始时间由 GitHub Actions 决定。运行预算全部位于 [`config.json`](config.json)。

| 配置 | Pages 阶段 | Release 阶段 | 作用 |
| --- | --- | --- | --- |
| `max_requests` | 900 | 650 | 单轮采集 API 请求上限 |
| `discovery_pages` | 8 | 5 | 最多发现 800 或 500 条账号记录 |
| `hydrate_limit` | 800 | 550 | 最多补全的资料数量 |
| `refresh_limit` | 40 | 80 | 最多刷新的旧资料数量 |
| `refresh_hours` | 168 | 168 | 资料重新检查的时间间隔 |
| `refresh_buckets` | 8 | 8 | 一轮刷新最多检查的桶数 |
| `reconcile_pages` | 1 | 1 | 旧账号区间的一页对账 |
| `reserve_requests` | 100 | 350 | 从响应头观察到的剩余额度保留量 |

基础预算位于 `sync`，Release 阶段的覆盖值明确写在 `sync.release_budget`。当 manifest 已引用 Release 资产，或配置指定 Release 发布时，采集器使用后者，为分片上传保留额度。第一次大批数据转为 Release 存储时，上传可以跨多个定时批次完成，待发布版本保持固定。

GitHub Actions 的普通 `GITHUB_TOKEN` 限额为每仓库每小时 1,000 次请求。采集器还读取响应的实际剩余额度和重试时间。Release 发布另有每轮 300 次写入预算，写入至少间隔 1 秒，给仓库推送和 Pages 发布保留余量。[GitHub REST API limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)

## 按需搜索

账号按数字 ID 分桶，首次配置的桶大小为 4096。字段分别生成连续一至三个 Unicode 码点的索引片段；每个片段记录它出现在哪些桶里。多个查询词先求候选桶交集，查询端再读取这些桶并核对每个人的原始字段。一次资料更新只重建受影响的桶和词分片。

该设计借鉴 Cargo sparse index 的“标识映射到静态路径、按需 HTTP 读取”。关键词查询由 DevRel 的 JSON 片段索引和 LMM API 适配层完成。[Cargo registry index](https://doc.rust-lang.org/cargo/reference/registry-index.html)

LMM API 的 JSON 查询入口为 `/api/devrel/search`。例如：

```sh
curl --get 'https://api.lmm.best/api/devrel/search' \
  --data-urlencode 'q=rust 上海' \
  --data-urlencode 'min_followers=10' \
  --data-urlencode 'min_repos=3' \
  --data-urlencode 'profile=ready' \
  --data-urlencode 'limit=20'
```

查询适配层支持以下条件，具体错误与分页行为由 LMM API 接口负责。

| 参数 | 含义 |
| --- | --- |
| `q` | 多个关键词同时匹配，支持英文与中文子串 |
| `login` | 精确 GitHub 用户名 |
| `company`、`location` | 对应公开字段的子串 |
| `type` | `user`、`organization` 或 `bot` |
| `profile` | `ready` 或 `pending`；省略时按接口默认状态范围查询 |
| `min_followers`、`max_followers` | 粉丝数范围 |
| `min_repos`、`max_repos` | 公开仓库数量范围 |
| `created_from`、`created_to` | 注册日期范围，格式 `YYYY-MM-DD` |
| `after`、`generation` | 上一页返回的 ID 游标和发布版本 |
| `limit` | 每页 1–50 条 |

分页沿用同一组筛选条件与发布版本。读取达到查询预算时，接口通过 `partial` 和后续游标说明还可以继续检查哪些账号。目录总人数与某次查询的匹配人数是两个独立值。

Pages 本身提供静态 JSON。向 `manifest.json?q=rust` 添加参数不会改变 GitHub Pages 返回的数据。可执行 URL 查询使用上述 LMM API 入口，或者由读取该协议的客户端完成。

## 容量与存储

默认 `publish.mode` 为 `auto`。较小的数据集直接发布到 Pages 的 `snapshots/<generation>/` 目录。每份发布目录中的文件均为 JSON，文件路径包含发布版本；客户端更新 manifest 后再读取对应版本。

Pages 发布预算为 700 MiB，低于 GitHub 的 1 GB 站点上限。超过预算后，发布器把数据桶和词分片上传为**同一仓库的不可变 Release JSON 资产**，Pages 继续发布小型 manifest。manifest 中的 `path` 自动改为这些资产的 HTTPS 地址。[GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)

Release 模式保留没有变化的资产引用，每轮只上传新增或修改的分片。上传成功并保存 URL 后，当前 Git 树中对应的本地分片被移除；后续同步按需读取已有资产。一次上传未完成时，`data/publication.json` 固定待发布版本，下次工作流先续传该版本，再恢复后续采集。每个 Release 最多分配 400 个资产，低于官方每个 Release 的 1,000 个资产上限。[GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)

单个 JSON 文件预算为 60 MiB，匹配 LMM 查询端的 64 MiB 读取限制，并低于 GitHub 普通 Git 文件的 100 MiB 硬上限。词分片到达 2 MiB 时按更长的 SHA-256 前缀继续分开。当前本地数据文件另有 3 GiB 预算；这些检查发生在持久化游标之前。[GitHub large-file limits](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)

全网枚举和资料补全需要持续消耗真实 API 配额。`manifest.counts` 显示实际保存的唯一账号、已补全、待补全和当前不可访问的数量；`sync.discovery_since` 显示发现游标，`caught_up_at` 记录最近到达枚举末尾的时间。最大 ID 不是账号总数，项目不据此生成覆盖率百分比。首次部署完成表示采集与发布链路可运行，实际覆盖范围以该 manifest 为准。

Git 历史与旧 Release 资产仍受托管平台的运维约束。当前存储预算衡量现行数据和单个 JSON 文件，不能代表 Git 历史总占用。工作流不会改写 Git 历史或删除仍可能被其他客户端引用的旧资产；达到容量上限时会保留最后有效进度并报告具体文件或预算。

## 运行与部署

本项目没有 npm 运行依赖，直接使用 Node.js 22 及以上版本。

```sh
npm test
npm run sync
npm run build
```

采集命令按顺序读取 `DEVREL_GITHUB_TOKEN`、`GH_TOKEN` 或 `GITHUB_TOKEN` 环境变量。公开接口也可匿名调用，匿名配额会更低。Token 只放在环境变量或 Actions 的凭据服务中，生成的数据、日志和 Pages 文件均不包含凭据。

将公开仓库的 Pages Source 设为 **GitHub Actions**，运行 **Sync public accounts and publish JSON** 工作流即可开始。仓库默认分支为 `main`，并发组保证一次只有一个同步任务写入检查点。工作流需要 `actions: read`、`contents: write`、`pages: write` 和 `id-token: write`。

上传 Pages 制品后，工作流每 5 秒查询本轮运行的制品列表，最多等待 60 秒。只有列表中出现本次上传返回的制品 ID，且名称为 `github-pages`、尚未过期，才开始部署。超时或权限错误会明确失败；采集步骤的失败状态也继续保留。[GitHub Actions artifacts API](https://docs.github.com/en/rest/actions/artifacts#list-workflow-run-artifacts)

如需仅恢复发布，手动运行工作流时将 `sync` 设为 `false`。这会复用当前数据版本。`DEVREL_CONFIG`、`DEVREL_DATA`、`DEVREL_OUTPUT` 可分别指定配置、数据目录和构建输出目录，默认是 `config.json`、`data` 和 `_site`。

## 验证

测试使用临时目录和可控的 GitHub 响应，覆盖失败后的精确游标续跑、去重、高 ID 优先账号、改名、ETag、不可访问状态、持久重试时间、跨语言字符协议、中文查询交集、旧词移除、只读取受影响桶、分片扩容、JSON 发布、Release 增量上传及中断恢复。

自动测试通过后，真实运行仍需检查工作流结果、数据提交以及公开 `manifest.json`。应比较其 `generation`、实际计数和发布路径，验证该版本能够被查询端读取。测试中的夹具数量不作为真实账号覆盖数。

## 来源与许可证

软件以 AGPL-3.0-or-later 发布。GitHub 账号资料来自对应账号的公开 API 响应，`meta.source_url` 标出每份记录的来源；源码许可证不替账号所有者重新授权其文字、头像或个人资料。

功能参考 [ghfind](https://ghfind.com/)，静态按需读取参考 [Cargo sparse index](https://doc.rust-lang.org/cargo/reference/registry-index.html)。本仓库独立实现采集、分片和发布协议。
