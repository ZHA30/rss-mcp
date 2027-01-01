# RSS MCP

Headless RSS hosting and publishing service for AI Agents on Cloudflare Workers and D1, with MCP, OAuth 2.1, and a Web Console.

## Quick Start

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

## Features

- **MCP Publishing**: Exposes 16 management tools and 3 read-only resources with layered global/channel instructions, cross-channel search, atomic slug rename, single-revision inspection, and batch publishing.
- **OAuth 2.1**: Supports RFC 9728/8414/7591 discovery, dynamic client registration, PKCE `S256`, refresh token rotation, and grant revocation.
- **Web Console**: Provides first-visit admin setup, channel management, instruction editing, rollback, key management, and bilingual UI.
- **Feed Delivery**: Serves token-authenticated RSS 2.0, JSON Feed 1.1, and OPML 2.0 via `/feed/<slug>.xml`, `/feed/<slug>.json`, and `/opml.xml`.
- **History & Retention**: Retains 30 reversible revisions per channel and purges archived channels after 7 days.

## Configuration

| Option | Default | Purpose |
| --- | --- | --- |
| `DB` | `rss-mcp-db` | D1 database binding. |
| `ASSETS` | `./web/dist` | Static asset directory for the Web Console. |
| `TIMEZONE` | `UTC` | IANA timezone for version date tags. |

## Documentation

- [Design Contract](design.md) — Subsystem boundaries and acceptance criteria.
- [Wrangler Config](wrangler.jsonc) — Worker, build, D1, and Cron configuration.

## License

Released under the [MIT License](LICENSE).
