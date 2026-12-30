# rss-mcp

rss-mcp 是运行在 Cloudflare Workers 和 D1 上的 MCP 服务，让 AI Agent 发布内容，让读者通过 RSS 或 JSON Feed 订阅。

## 快速开始

### 部署到 Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ZHA30/rss-mcp)

部署后，在 Worker 的 **Settings → Variables and Secrets** 添加 `MCP_TOKEN` 和 `FEED_TOKEN`。

```bash
pnpm install
pnpm deploy
pnpm exec wrangler secret put MCP_TOKEN
pnpm exec wrangler secret put FEED_TOKEN
```

### 连接 MCP 客户端

在支持远程 Streamable HTTP 的 MCP 客户端中配置服务，将示例域名和 `MCP_TOKEN` 替换成实际值：

```json
{
  "mcpServers": {
    "rss-mcp": {
      "url": "https://your-worker.example.com/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_TOKEN>"
      }
    }
  }
}
```

连接后调用 `list_channels` 验证服务可用；全新数据库应返回空频道列表。

## 核心功能

- **通过 MCP 发布**：管理频道以及全局与频道两级发布指令，批量发布 Markdown 或 HTML 条目，并支持图片与音视频附件。
- **订阅与导出**：通过 `/feed/<slug>.xml` 提供 RSS 2.0，通过 `/feed/<slug>.json` 提供 JSON Feed 1.1，并支持从 `/opml.xml` 导出频道列表。
- **令牌鉴权订阅**：所有订阅源与 OPML 导出均需使用独立于 MCP 的 `FEED_TOKEN` 访问，防止未授权抓取与索引。
- **版本回滚与自动清理**：每个频道保留最近 30 条可逆变更记录，归档频道在 7 天缓冲期后由定时任务自动彻底删除。

## 配置说明

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `MCP_TOKEN` | 未设置（必填） | `/mcp` 的 Bearer 访问密钥，未设置时拒绝访问。 |
| `FEED_TOKEN` | 未设置（必填） | 所有订阅源与 OPML 导出的共享密钥，可通过 `?token=` 或 Bearer 请求头提供。 |
| `DB` | `rss-mcp-db` | 频道、条目、变更记录和全局指令使用的 D1 数据库绑定。 |
| `TIMEZONE` | `UTC` | 生成频道版本日期标签所用的 IANA 时区。 |

## 相关文档

- [系统设计约定](design.md) — 功能边界与验收条件。
- [Wrangler 配置](wrangler.jsonc) — Worker 与 D1 绑定配置。
- [本地密钥示例](.dev.vars.example) — 本地开发用的环境变量模板。
- [Cloudflare 自动配置资源](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning) — 部署时自动创建并绑定资源的规则。

## 许可证

采用 [MIT 许可证](LICENSE)。
