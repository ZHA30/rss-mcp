# rss-mcp

面向 AI Agent 的无头 RSS 发布与托管 MCP 服务，运行于 Cloudflare Workers 与 D1。

## 快速开始

需要 Node.js 22+、pnpm 与已登录的 Cloudflare Wrangler CLI。

```bash
pnpm install
wrangler d1 create rss-mcp-db     # 将返回的 database_id 填入 wrangler.jsonc
pnpm db:migrate:remote
wrangler secret put MCP_TOKEN     # 必填，用于 MCP 端点鉴权
wrangler secret put FEED_TOKEN    # 可选，用于私有订阅与 OPML 导出鉴权
pnpm deploy
```

部署完成后，在支持远程 Streamable HTTP 的 MCP 客户端中配置 `/mcp` 端点：

```json
{
  "mcpServers": {
    "rss-mcp": {
      "url": "https://<YOUR_WORKER_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_TOKEN>"
      }
    }
  }
}
```

## 核心功能

- **无状态 MCP 频道与条目管理**：通过 `POST /mcp` 提供 8 个工具、全局工作流指令与频道指令资源，支持显式初始化频道、配置频道级 `instructions` 渐进加载、切换状态及批量发布/删除（每批 1–20 条）。
- **多格式订阅与 OPML 导出**：按访问域名动态输出 `/feed/<slug>.xml`（RSS 2.0）、`/feed/<slug>.json`（JSON Feed 1.1）、支持按标签分组与筛选的 `/opml.xml`（OPML 2.0）以及站点 `/favicon.ico` 与 `/favicon.svg`。
- **图文与音视频混合发布**：支持 `content_md` 与 `content_html` 双正文输入并统一做防 XSS 安全清洗与中文摘要提取，完整覆盖 RSS 2.0 条目字段及音视频 `duration`、Media RSS 与 iTunes 播客标签。
- **双密钥公私隔离与边缘缓存**：公开频道支持 `ETag` / `Last-Modified` 304 协商与 Cloudflare 边缘缓存主动失效，私有频道与 OPML 导出凭 `FEED_TOKEN`（`?token=` 或 `Authorization: Bearer`）鉴权并默认禁止索引与来源泄露。
- **双轨版本号与可逆回滚**：每频道保留最近 30 次变更的整型版本号与 `YYYY.MM.DD.<seq>` 日期标签，支持无变更发布自动跳过、按任一版本标识干跑预览与可逆回滚。

## 配置说明

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `MCP_TOKEN` | （必填） | 校验 `/mcp` 端点 `Authorization: Bearer` 请求头的访问密钥。 |
| `FEED_TOKEN` | （可选） | 访问所有私有频道订阅与 `/opml.xml` 导出的共享密钥，未配置时拒绝访问。 |
| `DB` | `rss-mcp-db` | 在 [wrangler.jsonc](wrangler.jsonc) 中绑定的 Cloudflare D1 数据库实例。 |
| `TIMEZONE` | `UTC` | 在 [wrangler.jsonc](wrangler.jsonc) 中配置的 IANA 时区，用于生成版本标签日期前缀并在无效时回退 `UTC`。 |

## 相关文档

- [系统设计约定](design.md) — 各子系统的目标、边界、验收条件与实现入口。
- [Wrangler 配置](wrangler.jsonc) — Cloudflare Workers 运行时、环境变量与 D1 绑定配置。
- [本地密钥示例](.dev.vars.example) — 本地开发使用的 `MCP_TOKEN` 与 `FEED_TOKEN` 模板。
- [数据库建表脚本](migrations/0001_init.sql) — 频道、条目与修订历史表的完整 D1 Schema。
- [CI 工作流](.github/workflows/ci.yml) — GitHub Actions 自动类型检查与测试配置。

## 许可证

基于 [MIT License](LICENSE) 开源。
