import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import { execFileSync } from 'node:child_process'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), { name: 'mira-voice-native', closeBundle() { execFileSync(process.execPath, [resolve(__dirname, 'scripts/build-voice-native.mjs')], { stdio: 'inherit' }) } }],
    build: {
      sourcemap: 'hidden',
      outDir: 'dist-electron',
      rollupOptions: {
        input: resolve(__dirname, 'electron/main.ts'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'dist-electron',
      emptyOutDir: false,
      rollupOptions: {
        input: { preload: resolve(__dirname, 'electron/preload.ts'), trayPreload: resolve(__dirname, 'electron/trayPreload.ts') },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
      },
    },
    root: '.',
    build: {
      sourcemap: 'hidden',
      outDir: 'dist',
      rollupOptions: {
        input: { index: resolve(__dirname, 'index.html'), tray: resolve(__dirname, 'tray.html') },
      },
    },
  },
})
