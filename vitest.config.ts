import { defineConfig } from 'vitest/config'

export default defineConfig({
    test: {
        include: ['tests/unit/**/*.test.ts'],
        environment: 'node',
        // The deep-nesting test takes seconds on a fast machine; shared CI runners are several times slower
        testTimeout: 60000,
    },
    // The skill is imported as text, the same way esbuild bundles it into the app
    plugins: [{
        name: 'markdown-as-text',
        transform(code, id) {
            if (id.endsWith('.md')) return { code: `export default ${JSON.stringify(code)}`, map: null }
        },
    }],
})
