// Makes dist/wattever.tgz: one bundled program plus the app's page, installable with npx.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = `${root}dist/package`;
const page = `${root}../../apps/ui/dist`;
if (!existsSync(`${page}/index.html`)) throw new Error('Build the app first: npm run build --workspace apps/ui');
const { version, dependencies } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
rmSync(`${root}dist`, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [`${root}src/main.ts`], outfile: `${out}/wattever.mjs`, bundle: true, platform: 'node', format: 'esm', target: 'node20', external: ['serialport'],
  // Some bundled libraries still use require.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
});
cpSync(page, `${out}/ui`, { recursive: true });
cpSync(`${root}../../LICENSE`, `${out}/LICENSE`);
writeFileSync(`${out}/README.md`, 'WattEver: control a FNIRSI DPS-150 or DPS-150P from an AI agent or the command line.\n\nhttps://github.com/Anat01y/wattever\n');
writeFileSync(`${out}/package.json`, JSON.stringify({
  name: 'wattever', version, description: 'Control a FNIRSI DPS-150 power supply from an AI agent or the command line', license: 'MIT', type: 'module',
  repository: 'github:Anat01y/wattever', bin: { wattever: 'wattever.mjs' }, engines: { node: '>=20' }, dependencies: { serialport: dependencies.serialport },
}, null, 2));
const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', `${root}dist`], { cwd: out, encoding: 'utf8', shell: process.platform === 'win32' }));
renameSync(`${root}dist/${filename}`, `${root}dist/wattever.tgz`);
console.log('packages/cli/dist/wattever.tgz');
