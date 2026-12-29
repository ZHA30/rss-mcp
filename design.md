# design.md

rss-mcp：运行在 Cloudflare Workers 与 D1 上的无头 RSS 发布与托管 MCP 服务，面向需要自动发布与维护订阅源的 AI Agent。

本文档只记录可核对的系统约定与实现入口，不规定实现路径。

| 范围 | 设计 | 实现入口 |
| --- | --- | --- |
| 系统目标 | 目标：AI Agent 通过无状态 MCP 接口管理频道并发布 Markdown 或 HTML 条目，订阅者通过标准 RSS 2.0、JSON Feed 1.1 与 OPML 2.0 获取内容；边界：不提供 Web 管理后台、多租户账号体系或内置第三方源抓取能力；验收：执行 `pnpm typecheck` 与 `pnpm test` 全部通过。 | [README](README.md)、[package.json](package.json)、[wrangler.jsonc](wrangler.jsonc) |
| 功能边界 | 目标：全部持久化数据与运行配置仅依赖单一 Cloudflare D1 绑定、`TIMEZONE` 公开变量及 `MCP_TOKEN`、`FEED_TOKEN` 两个密钥；边界：不依赖外部缓存服务、对象存储或消息队列，已归档频道对外部订阅与写入均不可用；验收：核对 `wrangler.jsonc`、`migrations/0001_init.sql` 与 `.dev.vars.example` 仅声明上述绑定与变量，且 `pnpm test test/mcp.test.ts` 全部通过。 | [wrangler.jsonc](wrangler.jsonc)、[env.ts](src/env.ts)、[.dev.vars.example](.dev.vars.example)、[0001_init.sql](migrations/0001_init.sql) |
| 鉴权与密钥 | 目标：`/mcp` 端点仅放行携带有效 `MCP_TOKEN` 的请求，私有频道订阅与 `/opml.xml` 导出仅放行提供有效 `FEED_TOKEN`（查询参数或 Bearer 请求头）的请求；边界：密钥未配置、全空白或不匹配时默认拒绝，MCP 鉴权失败返回 401，私有订阅与 OPML 导出鉴权失败返回 404 且不在公开文档中泄露密钥；验收：执行 `pnpm test test/auth.test.ts` 与 `pnpm test test/mcp.test.ts` 全部通过。 | [bearer.ts](src/auth/bearer.ts)、[env.ts](src/env.ts)、[index.ts](src/index.ts) |
| 频道管理 | 目标：支持频道创建、局部属性更新（含可清空的 `site_url`、`image_url`、`ttl` 与 1 至 4000 字符的频道级 `instructions`）及 `active`、`paused`、`archived` 状态切换；边界：新建频道必须显式传入 `title`、`description`、`is_private`、`max_items`（1 至 500）、`language` 与 `tags` 且不设服务端默认值，拒绝修改已归档频道，调小 `max_items` 时同步裁剪超限条目并记入版本历史；验收：执行 `pnpm test test/rollback.test.ts` 全部通过。 | [channels.ts](src/db/channels.ts)、[types.ts](src/db/types.ts)、[0001_init.sql](migrations/0001_init.sql) |
| 条目与版本回滚 | 目标：支持条目批量幂等发布、批量原子删除、关键词与时间下界检索分页，并以单调递增整型版本号与按 `TIMEZONE`（默认 `UTC`）生成的 `YYYY.MM.DD.<seq>` 版本标签双轨记录变更，支持按任一标识干跑预览及可逆回滚；边界：暂停或归档频道拒绝条目写入，无实质变更的重复发布不递增版本也不写入历史，单频道仅保留最近 30 条版本记录且回滚前推新版本号；验收：执行 `pnpm test test/rollback.test.ts` 全部通过。 | [items.ts](src/db/items.ts)、[revisions.ts](src/db/revisions.ts)、[version-tag.ts](src/db/version-tag.ts)、[0001_init.sql](migrations/0001_init.sql) |
| 内容净化与去重 | 目标：按优先级生成稳定唯一的条目标识，将 Markdown 或原始 HTML 正文清洗为安全 HTML，并生成适配中文标点与视觉宽度的纯文本摘要及首图回退地址；边界：过滤脚本、样式、内嵌框架、内联事件、危险协议与非语言类代码类名，对保留属性值做防逃逸转义并容错残缺闭合标签；验收：执行 `pnpm test test/guid-markdown.test.ts` 全部通过。 | [guid.ts](src/content/guid.ts)、[markdown.ts](src/content/markdown.ts) |
| Feed 与站点分发 | 目标：基于请求来源动态输出 RSS 2.0（含完整条目字段、音视频 Media RSS 与 iTunes 播客标签）、JSON Feed 1.1、支持标签分组与筛选的 OPML 2.0（`/opml.xml`）及站点图标（`/favicon.ico`、`/favicon.svg`），并在公开频道上支持条件请求 304 与边缘缓存；边界：私有频道与 OPML 导出不写入共享边缘缓存并附加禁止索引与禁止引用来源头，所有分发响应附加防 MIME 嗅探头；验收：执行 `pnpm test test/feed.test.ts` 与 `pnpm test test/mcp.test.ts` 全部通过。 | [rss.ts](src/feed/rss.ts)、[json-feed.ts](src/feed/json-feed.ts)、[opml.ts](src/feed/opml.ts)、[cache.ts](src/feed/cache.ts)、[favicon.ts](src/feed/favicon.ts) |
| MCP 接口 | 目标：通过无状态 Streamable HTTP 端点暴露全局 `instructions`、8 个频道与条目管理工具、只读频道列表资源与 `rss://channels/{slug}/instructions` 模板，变更成功后主动刷新对应公开频道边缘缓存；边界：列表与资源目录仅返回 `has_instructions` 而不吐出规则全文，`get_channel` 默认返回紧凑版本摘要，单次批量发布与删除均限 1 至 20 条，列表正文按源格式返回，异常与校验失败统一返回结构化错误；验收：执行 `pnpm test test/mcp.test.ts` 全部通过。 | [server.ts](src/mcp/server.ts)、[schemas.ts](src/mcp/schemas.ts)、[index.ts](src/index.ts) |
