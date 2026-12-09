#!/usr/bin/env node
// 只读自测：启动 server.mjs 子进程，走一遍 initialize → tools/list → 逐个调用「没有必填参数的只读工具」。
// 只读，不会写入任何数据。用法：
//   QINGZHANG_USERNAME=xxx QINGZHANG_PASSWORD=xxx [QINGZHANG_URL=http://127.0.0.1:3218] node smoke.mjs [工具名 ...]
// 给了工具名就只调用这些工具（参数全部留空，适合测无必填参数的工具）。
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const here = path.dirname(fileURLToPath(import.meta.url))
if (!process.env.QINGZHANG_USERNAME || !process.env.QINGZHANG_PASSWORD) {
  console.error("请先设置 QINGZHANG_USERNAME 和 QINGZHANG_PASSWORD")
  process.exit(1)
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(here, "server.mjs")],
  cwd: here,
  env: { ...process.env },
  stderr: "pipe",
})
const client = new Client({ name: "qingzhang-mcp-smoke", version: "1.0.0" })
await client.connect(transport)
transport.stderr?.on("data", (chunk) =>
  process.stderr.write(`[server] ${chunk}`),
)

const { tools } = await client.listTools()
const wanted = process.argv.slice(2)
const targets = tools.filter((item) => {
  if (wanted.length) return wanted.includes(item.name)
  return item.annotations?.readOnlyHint && !item.inputSchema?.required?.length
})

let failed = 0
for (const item of targets) {
  try {
    const result = await client.callTool({ name: item.name, arguments: {} })
    const text = (result.content || [])
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n")
    if (result.isError) throw new Error(text)
    console.log(
      `✔ ${item.name}｜${text.length} 字｜${text.split("\n")[0].slice(0, 90)}`,
    )
  } catch (error) {
    failed += 1
    console.log(`✘ ${item.name}｜${error.message}`)
  }
}
console.log(
  `共 ${tools.length} 个工具，本次调用 ${targets.length} 个${failed ? `，失败 ${failed} 个` : ""}`,
)
await client.close()
process.exit(failed ? 1 : 0)
