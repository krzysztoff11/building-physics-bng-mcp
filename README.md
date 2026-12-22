# Building Physics & UK BNG Metric MCP Server

Deterministic **Model Context Protocol (MCP)** server for building thermal physics, UK Biodiversity Net Gain (BNG), and heat pump sizing. Built for AI agents (Claude Desktop, Cursor, Cline, n8n, LangGraph) with **Zero-PII**, **< 2 ms stateless execution on Cloudflare Workers**, and per-call settlement via **SettleGrid (`@settlegrid/mcp`)**.

## Why This MCP Server Exists

LLMs routinely miscalculate EN ISO 6946 combined thermal bridging U-values, DEFRA Biodiversity Net Gain time-to-target discount factors, and EN 442 low-temperature radiator oversizing multipliers. This server exposes **6 deterministic, auditable tools** grounded in primary UK and European engineering standards:

| Tool | Price / Call | Primary Standard |
|---|---:|---|
| `calculate_iso6946_u_value` | `$0.03` | EN ISO 6946:2017 (Combined Method bridging, Rsi/Rse, Annex F, f_Rsi & UK Part L comparison) |
| `calculate_uk_bng_metric` | `$0.04` | UK Statutory Biodiversity Metric 4.0 (Environment Act 2021 Schedule 7A, 10% gain & trading rules) |
| `calculate_mcs_heat_pump_sizing` | `$0.03` | MCS MIS 3005-D / BS EN 12831 (Room heat loss, DHW, EN 442 ΔT50 radiator multipliers & SCOP) |
| `check_uk_part_l_compliance` | `$0.03` | UK Approved Document L (2021 Edition, England — limiting & notional checks + 55°C flow temp) |
| `calculate_condensation_dewpoint` | `$0.02` | EN ISO 13788 / BS 5250 (Dew point, internal surface RH_si, mould 80% threshold & critical f_Rsi) |
| `list_building_physics_constants` | `$0.01` | CIBSE / ISO 10456 Material Conductivities, ISO 6946 Surfaces, Part L Limits & BNG Multipliers |

## Security & Privacy (Zero-PII)
- **Zero Personal Data (Zero-PII):** Only generic building element layers, anonymous room dimensions, and ecological habitat parameters are processed.
- **Stateless & Zero-Retention:** No databases, no external third-party API keys, no request payload storage.
- **MIT Licensed** open-source codebase.

## Quick Connect (Streamable HTTP MCP)

Get your SettleGrid API key (`sg_live_...`) at [settlegrid.ai](https://settlegrid.ai).

### Claude Desktop / Cursor / Cline (`mcp.json` / `claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "building-physics-bng": {
      "type": "http",
      "url": "https://building-physics-bng-mcp.krisfal-tools.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer sg_live_YOUR_API_KEY"
      }
    }
  }
}
```

### Example JSON-RPC Call (`calculate_iso6946_u_value`)
```bash
curl -X POST https://building-physics-bng-mcp.krisfal-tools.workers.dev/mcp \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sg_live_YOUR_API_KEY" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "calculate_iso6946_u_value",
      "arguments": {
        "elementType": "external_wall",
        "layers": [
          { "name": "Plasterboard", "materialCode": "PLASTERBOARD_GYPSUM", "thicknessMm": 12.5 },
          { "name": "Aerated Block", "materialCode": "AERATED_CONCRETE_BLOCK", "thicknessMm": 100 },
          { "name": "PIR Insulation", "materialCode": "PIR_FOAM_BOARD", "thicknessMm": 100 },
          { "name": "Cavity 50mm", "materialCode": "AIR_CAVITY_UNVENTILATED_50MM" },
          { "name": "Brick Outer Leaf", "materialCode": "BRICK_OUTER_LEAF", "thicknessMm": 102.5 }
        ]
      }
    }
  }'
```

## Local Development & Testing

```bash
npm install
npm run typecheck
npm test
npm run dev
```

## License

MIT — © 2026 KRIS FAL LTD
