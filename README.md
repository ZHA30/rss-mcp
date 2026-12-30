# RSS MCP

运行在 Cloudflare Workers 与 D1 上的 RSS 发布托管服务，提供 MCP 接口、OAuth 2.1 授权与 Web 控制台。

## 快速开始

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZHA30/rss-mcp)

```bash
pnpm install
pnpm deploy
```

```json
{
  "mcpServers": {
    "rss-mcp": {
      "url": "https://your-worker.example.com/mcp"
    }
  }
}
```

## 核心功能

- **MCP 发布与分层指令**：提供 10 个管理工具与 3 个只读资源，支持全局与频道两级指令及 Markdown/HTML/媒体附件批量发布。
- **OAuth 2.1 与密钥管理**：内置 RFC 9728/8414/7591 发现、动态客户端注册、PKCE `S256`、Refresh Token 轮换及 Web 端令牌管理。
- **Web 控制台**：提供频道配置、状态切换、版本回滚、只读条目预览、全局指令编辑、动态取色与中英双语界面。
- **订阅与导出**：通过 `/feed/<slug>.xml`、`/feed/<slug>.json` 与 `/opml.xml` 输出 RSS 2.0、JSON Feed 1.1 与 OPML 2.0。
- **版本回滚与定时清理**：单频道保留最近 30 条版本历史，归档频道满 7 天自动清理。

## 配置说明

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `DB` | `rss-mcp-db` | D1 数据库绑定。 |
| `ASSETS` | `./web/dist` | Web 控制台静态资源绑定。 |
| `TIMEZONE` | `UTC` | 版本日期标签时区（IANA）。 |

## 相关文档

- [系统设计约定](design.md) — 子系统契约、边界与验收条件。
- [Wrangler 配置](wrangler.jsonc) — Worker、D1、Cron 与静态资源配置。

## 许可证

采用 [MIT 许可证](LICENSE)。
