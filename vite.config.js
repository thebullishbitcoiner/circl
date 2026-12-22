import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const version = `v${pkg.version}`
// Unique per build, so a redeploy of the same version still counts as new.
const buildId = `${pkg.version}-${Date.now().toString(36)}`

// Writes dist/version.json; the running app polls it to notice new deploys.
const versionFile = () => ({
  name: 'circl-version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ version, build: buildId }),
    })
  },
})

export default defineConfig({
  plugins: [react(), versionFile()],
  define: {
    global: 'globalThis',
    __APP_VERSION__: JSON.stringify(version),
    __BUILD_ID__: JSON.stringify(buildId),
  },
})
