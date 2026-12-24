// Writes the style sheets to dist/: styles.css (tokens, provisional theme,
// components and the application shell), base.css (tokens and components, for a replacement theme),
// and themes/provisional.css.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const out = (p, text) => writeFileSync(new URL(`../dist/${p}`, import.meta.url), text);
mkdirSync(new URL('../dist/themes/', import.meta.url), { recursive: true });
const tokens = src('tokens/tokens.css'), theme = src('themes/provisional.css'), components = src('components/components.css') + '\n' + src('components/shell.css');
out('styles.css', [tokens, theme, components].join('\n'));
out('base.css', [tokens, components].join('\n'));
out('themes/provisional.css', theme);
console.log('wrote dist/styles.css, dist/base.css, dist/themes/provisional.css');
