/** Type checks and compiles to /dist, then copies the files the compiler leaves out. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { projectRoot } from '../src/leads/store.ts';

const root = projectRoot();
rmSync(path.join(root, 'dist'), { recursive: true, force: true });
const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');
execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });
copyFileSync(path.join(root, 'src/report/report.css'), path.join(root, 'dist/src/report/report.css'));
console.log('Built to dist. Start it with: npm start');
