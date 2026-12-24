import js from '@eslint/js';
import hooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default [
    { ignores: ['dist/', 'build/', '**/node_modules/'] },
    js.configs.recommended,
    {
        rules: {
            'one-var': ['error', 'never'],
            'prefer-const': 'error',
            'object-shorthand': 'error',
            eqeqeq: 'error',
            curly: ['error', 'multi-line', 'consistent'],
        },
    },
    {
        files: ['src/**/*.{js,jsx}'],
        languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { 'react-hooks': hooks },
        rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
    },
    { files: ['src/**/*.worker.js'], languageOptions: { globals: globals.worker } },
    { files: ['service/**/*.js'], languageOptions: { sourceType: 'commonjs', globals: globals.node } },
    { files: ['*.js', 'tests/**', 'tools/**'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
    // these run inside the page, in development
    {
        files: ['tools/verify-ui.mjs'],
        languageOptions: { globals: { engine: 'readonly', gestures: 'readonly', camera: 'readonly' } },
    },
];
