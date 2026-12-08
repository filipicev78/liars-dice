import { readFile, mkdir, copyFile } from 'node:fs/promises';
import { build } from 'esbuild';

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/rules.js': ['rules.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/dice.svg': ['dice.svg', 'image/svg+xml'],
  '/fonts/barlow-condensed-700-latin.woff2': ['fonts/barlow-condensed-700-latin.woff2', 'font/woff2'],
  '/fonts/atkinson-hyperlegible-next-latin.woff2': ['fonts/atkinson-hyperlegible-next-latin.woff2', 'font/woff2'],
};

const assetsPlugin = {
  name: 'game-assets',
  setup(builder) {
    builder.onResolve({ filter: /^game-assets$/ }, () => ({ path: 'assets', namespace: 'game' }));
    builder.onLoad({ filter: /^assets$/, namespace: 'game' }, async () => {
      const entries = await Promise.all(Object.entries(assets).map(async ([path, [name, type]]) => [
        path, { type, data: await readFile(`public/${name}`, 'base64') },
      ]));
      return { contents: `export default ${JSON.stringify(Object.fromEntries(entries))};` };
    });
  },
};

await build({
  entryPoints: ['worker/index.js'],
  outfile: 'dist/server/index.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  plugins: [assetsPlugin],
});
await mkdir('dist/.openai', { recursive: true });
await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
