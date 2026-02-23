# xcodebuild-mcp

A token-efficient [MCP](https://modelcontextprotocol.io/) server for macOS/iOS development workflows.

> **Smart Server, Dumb Agent** — the server parses, filters, truncates, and sanitises all output before returning it. The LLM never sees raw build logs.

## Tools

| Tool | Description |
|---|---|
| `get_project_info` | Discover schemes, targets, configurations from an Xcode project/workspace |
| `get_simulators` | List booted simulators with optional OS version filtering |
| `build_project` | Build with xcbeautify sanitisation, error isolation, and strict truncation |
| `fast_incremental_build` | xcodemake incremental build with the same error rules |
| `analyze_unused_code` | Periphery scan with pagination (max 20 results/page) |

## Quick Start

```bash
# Install dependencies
npm install

# Build
npm run build

# Run (stdio transport — used by MCP clients)
npm start
```

## MCP Client Configuration

Add to your MCP client config (e.g. Claude Desktop, Copilot, Cursor):

```json
{
  "mcpServers": {
    "xcodebuild": {
      "command": "node",
      "args": ["/Users/you/dev/xcodebuild-mcp/dist/index.js"]
    }
  }
}
```

## Optional Dependencies

These tools are invoked by the server and will gracefully degrade with a helpful install message if missing:

| Tool | Install |
|---|---|
| `xcbeautify` | `brew install xcbeautify` |
| `xcodemake` | `brew install xcodemake` |
| `periphery` | `brew install peripheryapp/periphery/periphery` |

## Architecture

```
┌─────────────┐     stdio      ┌──────────────────────┐
│  LLM Client │ ◄────────────► │   xcodebuild-mcp     │
│  (Agent)    │  JSON-RPC      │   (Smart Server)     │
└─────────────┘                │                      │
                               │  ┌────────────────┐  │
                               │  │ exec wrapper   │  │  ← 200 MB maxBuffer
                               │  │ + graceful     │  │  ← ENOENT → install hint
                               │  │   degradation  │  │
                               │  └────────────────┘  │
                               │  ┌────────────────┐  │
                               │  │ error parser   │  │  ← regex extraction
                               │  │ + truncation   │  │  ← max 5-20 errors
                               │  │ + dedup        │  │  ← de-duplication
                               │  └────────────────┘  │
                               └──────────────────────┘
                                        │
                        ┌───────────────┼───────────────┐
                        ▼               ▼               ▼
                  xcodebuild      xcbeautify       periphery
                  xcrun simctl    xcodemake
```

## License

ISC
