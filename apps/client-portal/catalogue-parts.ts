import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

const QUERY = /^(.+)\.json\?part=(\d+)of(\d+)$/;
const PREFIX = '\0thyron-catalogue-part:';

/**
 * `import('./ar.json?part=1of2')`: the first of two halves of a message
 * catalogue (its keys in file order), as a module of its own. A catalogue
 * larger than the lazy-chunk budget (tools/perf/budgets.json) loads as two
 * chunks in parallel; the catalogue file itself stays whole for translators
 * and for the catalogue test. Used by the build and by the tests.
 */
export function catalogueParts(): Plugin {
  return {
    name: 'thyron-catalogue-parts',
    enforce: 'pre',
    async resolveId(source, importer) {
      const m = QUERY.exec(source);
      if (!m) return null;
      const file = await this.resolve(`${m[1]}.json`, importer, { skipSelf: true });
      // The id does not end in .json, so the JSON plugin leaves the module (JavaScript) alone.
      return file ? `${PREFIX}${m[2]}of${m[3]}:${file.id.replace(/\.json$/, '')}` : null;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const [, range, base] = /^([^:]+):(.+)$/.exec(id.slice(PREFIX.length))!;
      const [part, of] = range!.split('of').map(Number) as [number, number];
      const file = `${base}.json`;
      this.addWatchFile(file);
      const entries = Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>);
      const size = Math.ceil(entries.length / of);
      const slice = Object.fromEntries(entries.slice((part - 1) * size, part * size));
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(slice))});`;
    },
  };
}
