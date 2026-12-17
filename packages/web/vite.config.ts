/*
 * Copyright Maner·Fan
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { defineConfig } from 'vite'
import type { PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import { cpSync, createReadStream, existsSync, statSync } from 'fs'
import { VitePWA } from 'vite-plugin-pwa'
import mkcert from 'vite-plugin-mkcert'
import { visualizer } from 'rollup-plugin-visualizer'
import { readMobiVersion } from './src/core/lib/version'

// 从环境变量读取配置，支持 profile 机制覆盖
const hubUrl = process.env.MOBI_API_URL || 'http://localhost:2222'
const webPort = parseInt(process.env.MOBI_WEB_PORT || '5173', 10)
// 敏感提交会核对浏览器 Origin 和 loopback Host；代理的字符串简写会改写 Host。
const apiProxy = {
    '/api/temporary-secrets': { target: hubUrl, changeOrigin: false },
    '/api': hubUrl,
    '/manifest.webmanifest': hubUrl,
}

// mobi 产品版本：构建期从 cli package.json 读取（与 `mobi --version` 同源），注入为全局常量
const mobiVersion = readMobiVersion(resolve(__dirname, '../cli/package.json'))

// MOBI_DEV_HTTPS=1 启用 HTTPS dev（用于移动端 PWA / Service Worker 测试）；
// vite-plugin-mkcert 自动生成受信任证书（含 localhost + 当前所有局域网 IP），IP 变化无需手动改证书。
// 启用方式：bun run dev:https（默认 bun run dev 走 HTTP，PC 开发无需 HTTPS）
const useHttpsDev = process.env.MOBI_DEV_HTTPS === '1' || process.env.MOBI_DEV_HTTPS === 'true'

// MOBI_BUNDLE_ANALYZE=1 时生成 dist/stats.html（bundle 体积 treemap），供体积分析；日常构建不跑
const enableBundleAnalyze = process.env.MOBI_BUNDLE_ANALYZE === '1'

/**
 * 首屏 chunk 聚合参数（rolldown codeSplitting）。
 *
 * rolldown 默认自动拆分会把共享小模块拆成独立 chunk：实测产物 2492 个 JS、
 * 体积中位数 0.4KB（连 108 字节的图标都单独成文件），首屏一次要发 59 个 JS 请求。
 * 这里只聚合入口静态依赖链（$initial）：小于 20KB 的碎片合并、单块不超过 500KB。
 * 实测首屏请求 59 → 16、gzip 总量 431 → 422KB（不增反降），按需 chunk 不受影响。
 *
 * 注意：minSize 是 group 的约束，必须配 groups 才生效；也不能对动态链做同样的
 * 强行聚合——实测会话页共享模块聚合后请求 59→48，但 gzip 969→1210KB（+25%）。
 */
const INITIAL_CHUNK_MIN_SIZE = 20_000
const INITIAL_CHUNK_MAX_SIZE = 500_000

/** 画板字体的静态服务前缀（dev middleware 与构建产物同路径，见 excalidrawAssetsPlugin） */
const EXCALIDRAW_ASSETS_PREFIX = '/excalidraw-assets/'
/** 包内 excalidraw 产物根（fonts 的父目录）：EXCALIDRAW_ASSET_PATH 前缀与磁盘的映射基准。
 *  excalidraw 自行拼接 fonts/ 前缀，故 URL /excalidraw-assets/fonts/X ↔ 磁盘 prod/fonts/X */
const EXCALIDRAW_ASSETS_ROOT = resolve(__dirname, 'node_modules/@excalidraw/excalidraw/dist/prod')

/**
 * excalidraw 字体自托管（离线/内网无 CDN，spec 05）：
 * - 构建：closeBundle 把包内 fonts 复制进 dist/excalidraw-assets/fonts（产物 ~13MB，
 *   woff2 按 unicode-range 分片、浏览器按需拉取，不进主 bundle）
 * - dev：middleware 把同前缀请求直接 serve 包内目录，无需复制
 * 运行时入口（main.tsx）设置 window.EXCALIDRAW_ASSET_PATH 指向该前缀。
 */
const excalidrawAssetsPlugin = (): PluginOption => ({
    name: 'mobi-excalidraw-assets',
    configureServer(server) {
        // 不用 connect 的 path 前缀参数（其 strip 行为随版本有差），自判前缀最稳
        server.middlewares.use((req, res, next) => {
            const url = (req.url ?? '').split('?')[0]!
            if (!url.startsWith(EXCALIDRAW_ASSETS_PREFIX)) return next()
            const rel = url.slice(EXCALIDRAW_ASSETS_PREFIX.length)
            const file = resolve(EXCALIDRAW_ASSETS_ROOT, rel)
            if (!file.startsWith(EXCALIDRAW_ASSETS_ROOT) || !existsSync(file) || !statSync(file).isFile()) return next()
            res.setHeader('Content-Type', rel.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream')
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
            // 流式响应：首载按 unicode-range 并发拉几十个 woff2 分片，同步 readFileSync
            // 会逐请求阻塞 dev server 事件循环
            createReadStream(file).pipe(res)
        })
    },
    closeBundle() {
        cpSync(resolve(EXCALIDRAW_ASSETS_ROOT, 'fonts'), resolve(__dirname, 'dist/excalidraw-assets/fonts'), { recursive: true })
    },
})

export default defineConfig({
    plugins: [
        react(),
        tailwindcss(),
        // 画板字体自托管（spec 05）：离线/内网无 CDN
        excalidrawAssetsPlugin(),
        VitePWA({
            registerType: 'prompt',
            // 使用自定义 SW 注册逻辑，禁用插件自动注入
            injectRegister: false,
            // 不生成静态 manifest 文件，由 Hub 动态提供
            manifest: false,
            // 自定义 SW:处理 push + notificationclick + 缓存
            strategies: 'injectManifest',
            srcDir: 'src/core/pwa',
            filename: 'sw.ts',
            injectManifest: {
                // 允许预缓存较大的 JS chunk（默认 2 MiB 不够）
                maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
                // 预缓存只放应用壳：入口 + 首屏聚合组 + 入口 CSS + 品牌图标 + UI 字体（约 3MB）。
                // 按需 chunk（shiki 语言包、pdfjs、excalidraw、openui、elk 等，全量清单约 34MB）
                // 不再安装时下载，由 sw.ts 的 runtimeCaching 首次使用时落盘（方案 A，2026-11-17）。
                // 首屏聚合组统一命名为 initial-*，因此这里能按名字精确圈定壳资源。
                globPatterns: [
                    'index.html',
                    'assets/index-*.js',
                    'assets/index-*.css',
                    // 入口的真实 chunk：index-*.js 只是 40 字节的引入壳，实际代码/样式
                    // 落在 web-*.js / web-*.css（rolldown 按入口名命名），漏掉即离线白屏
                    'assets/web-*.js',
                    'assets/web-*.css',
                    'assets/initial-*.js',
                    'assets/initial-*.css',
                    // 打包器运行时是入口的静态依赖，但不属于用户模块，不会被 $initial 组捕获
                    'assets/rolldown-runtime-*.js',
                    'brand/*.{svg,png,ico}',
                    'fonts/**/*.woff2',
                ],
                // 画板字体（~13MB，unicode-range 分片按需加载）同样不进预缓存，
                // 由 runtimeCaching 首次使用时缓存
                globIgnores: ['excalidraw-assets/**'],
            },
            // type:'module' 让 dev SW 走 esbuild 打包 sw.ts（含 push/notificationclick handler），
            // 与生产 injectManifest 一致；缺省时插件用 generateSW 合成无 push handler 的占位 SW
            devOptions: {
                enabled: true,
                type: 'module',
            },
        }),
        // 仅在启用 HTTPS dev 时加载 mkcert：force:true 每次启动重新生成证书，跟踪本机 IP 变化
        ...(useHttpsDev ? [mkcert({ force: true })] : []),
        // bundle 体积分析（按需）：MOBI_BUNDLE_ANALYZE=1 bun run build
        ...(enableBundleAnalyze
            ? [
                  visualizer({
                      filename: 'dist/stats.html',
                      template: 'treemap',
                      gzipSize: true,
                      brotliSize: true,
                  }),
              ]
            : []),
    ] as PluginOption[],
    resolve: {
        alias: {
            '@': resolve(__dirname, 'src')
        }
    },
    // terminal 在 dev 下直连 Hub，绕过 Vite 8 + Bun 无法可靠转发的 WebSocket tunnel；
    // production 构建时该值为 undefined，客户端继续使用同源 origin。
    define: {
        __MOBI_HUB_URL__: JSON.stringify(process.env.NODE_ENV === 'production' ? undefined : hubUrl),
        __MOBI_VERSION__: JSON.stringify(mobiVersion),
    },
    // 首屏 chunk 聚合（说明见 INITIAL_CHUNK_MIN_SIZE / MAX_SIZE 常量处）。
    // 只配组内 minSize 不够：rolldown 的 minSize 是 group 的约束，必须配 groups 才会捕获模块。
    build: {
        rolldownOptions: {
            output: {
                // 聚合把多个模块塞进同一 chunk 后，跨 chunk 的循环依赖可能让模块在依赖
                // 未初始化时执行：实测首屏聚合后生产构建白屏（initial chunk 内
                // `x is not a function`）。开启严格执行顺序后按源码顺序初始化，代价是
                // 部分模块带运行时包装、体积略增。
                strictExecutionOrder: true,
                codeSplitting: {
                    minSize: INITIAL_CHUNK_MIN_SIZE,
                    groups: [
                        {
                            name: 'initial',
                            // $initial = 入口静态依赖链，只聚合首屏必须的碎片；
                            // 动态 import 的按需 chunk（shiki/excalidraw/pdfjs 等）不受影响。
                            tags: ['$initial'],
                            minSize: INITIAL_CHUNK_MIN_SIZE,
                            maxSize: INITIAL_CHUNK_MAX_SIZE,
                        },
                    ],
                },
            },
        },
    },
    server: {
        host: true,
        port: webPort,
        // mkcert 插件在启用时自动填充 server.https 的 cert/key
        ...(useHttpsDev ? { https: true } : {}),
        proxy: apiProxy
    },
    // prod 产物本地预览（vite preview）：与 server 同源代理，供性能基线等场景
    // 用真实 prod 构建对接 hub（如 MOBI_API_URL=http://localhost:2224 vite preview --port 5176）
    preview: {
        host: true,
        proxy: apiProxy
    }
})
