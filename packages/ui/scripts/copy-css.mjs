// Writes the style sheets to dist/: styles.css (fonts, tokens, the THYRON
// theme, components and the application shell), base.css (tokens and components, for another theme),
// fonts.css (the self-hosted IBM Plex faces; a bundler resolves their
// @fontsource addresses) and themes/thyron.css.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const out = (p, text) => writeFileSync(new URL(`../dist/${p}`, import.meta.url), text);
mkdirSync(new URL('../dist/themes/', import.meta.url), { recursive: true });
const fonts = src('fonts.css'), tokens = src('tokens/tokens.css'), theme = src('themes/thyron.css'), components = src('components/components.css') + '\n' + src('components/shell.css') + '\n' + src('charts/charts.css');
out('styles.css', [fonts, tokens, theme, components].join('\n'));
out('base.css', [tokens, components].join('\n'));
out('fonts.css', fonts);
out('themes/thyron.css', theme);
console.log('wrote dist/styles.css, dist/base.css, dist/fonts.css, dist/themes/thyron.css');
