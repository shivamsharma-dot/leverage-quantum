import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Unit, integration and component tests. Browser-free tests (api/, lib/, shared/)
// opt into the node environment with a `// @vitest-environment node` line.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.{js,jsx}', 'tests/integration/**/*.test.{js,jsx}', 'tests/component/**/*.test.{js,jsx}'],
    setupFiles: ['tests/setup.js'],
    restoreMocks: true,
  },
})
