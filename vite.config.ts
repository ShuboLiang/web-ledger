import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { minimal2023Preset } from "@vite-pwa/assets-generator/config"
import { VitePWA } from "vite-plugin-pwa"
import path from "node:path"
import { fileURLToPath } from "node:url"

const projectRoot = path.dirname(fileURLToPath(import.meta.url))

function resolveBasePath() {
  let rawBase = process.env.VITE_BASE_PATH || "/"
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith("--base=")) {
      rawBase = arg.slice("--base=".length)
    } else if (arg === "--base" && argv[i + 1]) {
      rawBase = argv[i + 1]
      i += 1
    }
  }
  const trimmed = rawBase.trim()
  return trimmed === "" || trimmed === "/"
    ? "/"
    : `/${trimmed.replace(/^\/+|\/+$/g, "")}/`
}

const basePath = resolveBasePath()
const escapedBase = basePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const pwaAssetPreset = {
  ...minimal2023Preset,
  maskable: {
    ...minimal2023Preset.maskable,
    padding: 0.12,
    resizeOptions: { background: "#0b2527", fit: "contain" as const },
  },
  apple: {
    ...minimal2023Preset.apple,
    padding: 0.08,
    resizeOptions: { background: "#0b2527", fit: "contain" as const },
  },
}

export default defineConfig({
  base: basePath,
  root: path.resolve(projectRoot, "apps/web"),
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      pwaAssets: {
        preset: pwaAssetPreset,
        image: "public/icon-512.svg",
        overrideManifestIcons: true,
      },
      manifest: {
        id: basePath,
        name: "轻账 · 专业记账工作台",
        short_name: "轻账",
        description: "带自然语言 AI 录入的本地优先记账工作台",
        lang: "zh-CN",
        start_url: basePath,
        scope: basePath,
        display: "standalone",
        orientation: "portrait-primary",
        theme_color: "#0f766e",
        background_color: "#f1f4f1",
        categories: ["finance", "productivity"],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: `${basePath}index.html`,
        navigateFallbackDenylist: [new RegExp(`^${escapedBase}api/`)],
        globPatterns: ["**/*.{css,html,svg,png,ico}"],
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) =>
              request.destination === "script" &&
              url.origin === self.location.origin &&
              url.pathname.startsWith(
                new URL("assets/", self.location.href).pathname,
              ),
            handler: "CacheFirst",
            options: {
              cacheName: "app-scripts",
              expiration: { maxEntries: 64, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
        ],
      },
    }),
  ],
  resolve: { alias: { "@": path.resolve(projectRoot, "apps/web/src") } },
  build: {
    outDir: path.resolve(projectRoot, "dist-web"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replaceAll("\\", "/")
          if (normalized.includes("vite/preload-helper")) return "react"
          if (!normalized.includes("/node_modules/")) return undefined
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/react-router") ||
            normalized.includes("/node_modules/scheduler/")
          )
            return "react"
          if (
            normalized.includes("@ant-design/plots") ||
            normalized.includes("@antv")
          )
            return "charts"
          if (normalized.includes("@ant-design/x")) return "ai-ui"
          if (
            normalized.includes("/node_modules/antd/") ||
            normalized.includes("@ant-design/icons")
          )
            return "antd"
          if (normalized.includes("@tanstack/react-query")) return "query"
          if (
            normalized.includes("react-markdown") ||
            normalized.includes("remark-gfm")
          )
            return "markdown"
          return undefined
        },
      },
    },
  },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:3218" } },
})
