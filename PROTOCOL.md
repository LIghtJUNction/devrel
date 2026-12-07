# DevRel JSON 协议 1

协议由一个 manifest、若干用户桶和若干词分片组成。读者先固定 manifest 的 `generation`，再读取它引用的文件。相对 `path` 以 manifest 所在目录解析；绝对 `path` 仅允许指向 `source.repository` 同仓库的 GitHub Release 下载地址。

## Manifest

```json
{
  "schema": 1,
  "generation": "24-character-content-generation",
  "generated_at": "2026-12-08T00:00:00.000Z",
  "bucket_size": 4096,
  "counts": {
    "indexed": 0,
    "ready": 0,
    "pending": 0,
    "unavailable": 0
  },
  "sync": {
    "discovery_since": 0,
    "refresh_after_id": 0,
    "reconcile_since": 0,
    "caught_up_at": null,
    "last_success_at": null,
    "retry_after": null
  },
  "buckets": [],
  "terms": {},
  "source": {
    "repository": "https://github.com/LIghtJUNction/devrel",
    "api": "https://api.github.com"
  }
}
```

上例是字段说明，零计数不是实际站点的覆盖声明。`indexed = ready + pending + unavailable`。`last_success_at` 表示完成整轮采集计划的时间，`generated_at` 表示该检查点生成时间；部分成功后遇到限流时，前者可以早于后者。

`bucket_size` 在创建数据集时由配置固定，允许 256–16384 范围内的二次幂。当前默认 4096，测试夹具使用 256。打开已有数据时配置必须一致，不隐式改变分桶方式。

每个桶引用包含以下字段。

| 字段 | 类型与含义 |
| --- | --- |
| `id` | 非负整数，`floor(github.id / bucket_size)` |
| `count`、`ready`、`unavailable` | 当前桶内状态计数 |
| `min_id`、`max_id` | 实际保存的最小、最大 GitHub ID |
| `path` | 当前发布版本的桶 JSON 地址 |
| `min_followers`、`max_followers` | `ready` 账号中的已知粉丝数边界，均未知时为 `null` |
| `min_repos`、`max_repos` | `ready` 账号中的已知公开仓库数边界，均未知时为 `null` |
| `bytes`、`user_bytes` | 构建器记录的桶字节数和独立资料 JSON 字节数；查询端可忽略 |

桶引用按 ID 升序，空桶不进入目录。读者应核对桶 ID、用户范围、实际记录数和状态计数，并把结构不一致作为数据读取错误处理。

## 用户桶

桶的结构为 `{"schema":1,"id":0,"users":[...]}`。`users` 按稳定的 GitHub 数字 ID 升序保存，每个 ID 在数据集中唯一。

每个记录具有 `github` 与 `meta` 两个对象。`github` 包含 `id`、`login`、`type`、`avatar_url`、`html_url`、`name`、`bio`、`company`、`location`、`blog`、`public_repos`、`public_gists`、`followers`、`following`、`created_at`、`updated_at`。已发现但未补全的详情字段为 `null`。

`login` 按 API 原文保存，接受 ASCII 字母、数字、连字符、历史下划线，以及可选的 `[bot]` 后缀，总长不超过 100 个字符。读者应接受历史用户名，例如 `up_the_irons`，不要套用新账号注册规则改写或拒绝已有公开记录。

`meta` 包含 `status`、`source_url`、`checked_at`、`fetched_at` 和 `etag`。`status` 是 `pending`、`ready` 或 `unavailable`；时间和 ETag 允许 `null`。`304` 只更新检查时间，`404` 保留最后资料并改为 `unavailable`。所有数值 ID 和计数必须是 JavaScript 安全整数。

资料 URL 是原始公开数据。展示端应检查可点击链接协议并安全渲染文本；资料中的字符串不能作为 HTML、命令或配置执行。

## 词分片

正规化逐 Unicode 码点执行 simple lowercase，不做 NFKC、词干化或音译。Go 对每个码点使用 `unicode.ToLower`。Node 对每个输入码点单独调用 `toLowerCase()`，若产生多个码点则取首码点；逐字转换避免希腊 sigma 的上下文变化。

对 `login`、`name`、`bio`、`company`、`location`、`blog`、`type` **分别**生成所有连续 1、2、3 个码点片段，包含字段内部的空格及标点，不跨字段拼接。同一桶中的相同片段只登记一次。所有已保存状态均进入该粗粒度索引，查询端明确选择需要的状态范围并核对原始字段。

计算 `SHA-256(UTF-8(gram))`，初始使用前两位十六进制字符选择词分片。大分片按更长前缀拆分，manifest 的 `terms` 将前缀映射到 JSON 地址。查询端必须选择与完整哈希匹配的**最长前缀**。

```json
{
  "schema": 1,
  "terms": {
    "rus": [0, 1],
    "ust": [0, 1],
    "上海": [1]
  }
}
```

上例仅说明词与桶号的关系；真实文件按照各词自己的哈希分片。桶号数组升序且无重复。删除最后一个对应账号或更新其字段时，构建器移除旧的桶号关系，并清理空词分片。

查询按空白分词。长度至少 3 个码点的词取全部连续三元片段，长度 2 取二元片段，长度 1 取一元片段。先对这些片段的桶号集合求交集，再在桶内验证同一账号是否满足每个查询词及结构化筛选，防止不同账号拼成一个假匹配。

协议示例：

| 输入 | 正规化或结果 |
| --- | --- |
| `İΣΟΣ RUST 上海` | `iσοσ rust 上海` |
| 查询 `RUST 上海` | `rus`、`ust`、`上海` |
| `SHA256("rust")` | `521fe5c9ece1aa1f8b66228171598263574aefc6fa4ba06a61747ec81ee9f5a3` |

## 路径与版本

Pages 模式使用 `snapshots/<generation>/buckets/...json` 和 `snapshots/<generation>/terms/...json`。独立资料 JSON 使用 Cargo 风格路径，例如数字 ID `123456` 位于 `snapshots/<generation>/users/12/34/123456.json`。

Release 模式把完整资料保存在用户桶中，manifest 的 `path` 指向不可变资产。读取某个 ID 时，根据 `bucket_size` 找到桶引用，再在桶内定位账号即可，查询端不需要猜测 Release 文件名。

Pages 部署可替换旧快照目录。遇到旧分片的 `404` 时，读者重新获取 manifest 并重试一次；仍失败则返回数据不可用。分页需要携带发布版本，版本变化时重新开始相同查询，不把不同版本的结果拼成一页。
