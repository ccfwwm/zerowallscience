import { fileURLToPath } from 'node:url'
import { standardDecoratorPlugin } from '../../../vitest.shared.ts'
import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
export default defineConfig({ plugins: [standardDecoratorPlugin(), tsconfigPaths({ projects: [fileURLToPath(new URL('../../../tsconfig.base.json', import.meta.url))] })], oxc: { jsx: { runtime: 'automatic' } }, resolve: {
  alias: {
    '@zerowall/dsh-plugin-python/runtime-path': fileURLToPath(new URL('../dsh-plugin-python/src/shared/runtime-path.ts', import.meta.url)),
    '@zerowall/dsh-plugin-ai-cloud/secrets': fileURLToPath(new URL('../dsh-plugin-ai-cloud/src/secrets/host/index.ts', import.meta.url)),
    '@zerowall/research-store/types': fileURLToPath(new URL('../research-store/src/types.ts', import.meta.url)),
    '@zerowall/research-store': fileURLToPath(new URL('../research-store/src/index.ts', import.meta.url)),
  },
  dedupe: ['react', 'react-dom'] }, test: { include: ['test/**/*.spec.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'], server: { deps: { inline: [/@deepseek-ai\/dsh-client-/] } }, testTimeout: 20000 } })
