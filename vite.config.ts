import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import { WORDPAD_ON } from './src/wordpad/flag.ts'
import { shortCommit, versionLabel, type BuildInfo } from './src/lib/version.ts'

/**
 * This build's version, fixed once here so every screen shows the same value
 * (src/lib/version.ts). Netlify hands the commit in COMMIT_REF; elsewhere git
 * is asked; with neither it reads "dev".
 */
function commitOf(): string {
  const fromNetlify = shortCommit(process.env.COMMIT_REF)
  if (fromNetlify) return fromNetlify
  try {
    return shortCommit(execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString()) || 'dev'
  } catch {
    return 'dev'
  }
}
const BUILD: BuildInfo = { time: new Date().toISOString(), commit: commitOf() }

/**
 * A BRIDGE build for the app's old address (src/lib/moved.ts): VITE_MOVED_TO
 * names the new one. Its service worker is the self-destroying one, so a phone
 * still running the old cached shell is not left on it: the old worker updates
 * to this, which unregisters, deletes the cached shell and reloads the page
 * from the network, i.e. into the bridge, which moves it (or sends its drafts
 * first). Unset, the normal worker, exactly as before.
 */
const BRIDGE = !!process.env.VITE_MOVED_TO

export default defineConfig({
  define: {
    __BUILD_TIME__: JSON.stringify(BUILD.time),
    __BUILD_COMMIT__: JSON.stringify(BUILD.commit),
  },
  plugins: [
    react(),
    {
      // The same stamp as a file beside the app, so a running (older) build
      // can say what "A new version is ready" would update it to. Not
      // precached (the worker caches js/css/html/png/svg only).
      name: 'tikshop-version-json',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({ ...BUILD, label: versionLabel(BUILD) }) + '\n',
        })
      },
    },
    tailwindcss(),
    VitePWA({
      // 'prompt', not 'autoUpdate'. autoUpdate reloads the page the moment a
      // new build lands, which during a broadcast means losing a half-typed
      // SKU. The app registers the worker itself (see src/lib/pwa.ts), watches
      // for updates, and offers a bar the operator taps when they are between
      // SKUs rather than mid-one.
      registerType: 'prompt',
      injectRegister: null,
      selfDestroying: BRIDGE,
      manifest: {
        name: 'Livestream Buddy',
        short_name: 'Live Buddy',
        description: 'Live listing and orders for TikTok Shop',
        theme_color: '#0f0f0f',
        // The splash background (29 Nov), so Android's own splash matches it.
        background_color: '#070708',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The app shell is cached so it opens with no signal. API calls are
        // never cached — stale listings are worse than none. Unpushed work
        // lives in the IndexedDB queue, not in the HTTP cache.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // The word pad switched off (src/wordpad/flag.ts): its chunks are
        // still built (never imported) but phones do not download them.
        // The Ads tab (src/ads, admins in Studio only) is never precached
        // either: most phones, Classic ones included, can never open it, so
        // they should not download it. It loads when the tab is opened.
        globIgnores: [...(WORDPAD_ON ? [] : ['**/WordPad-*.js', '**/BulkStrip-*.js']), '**/Ads-*.js'],
        navigateFallback: '/index.html',
        runtimeCaching: [
          {
            urlPattern: /^\/api\//,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  server: { port: 5173 },
})
