import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function prepare(exampleURL) {
  const app = dirname(fileURLToPath(exampleURL));
  const root = resolve(app, '../..');
  const temporary = mkdtempSync(join(tmpdir(), 'motion-example-'));
  const installed = join(app, 'node_modules', '@labpics', 'motion');
  try {
    if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/s', '/c', 'pnpm build'], { cwd: root, stdio: 'inherit', timeout: 180_000 });
    else execFileSync('pnpm', ['build'], { cwd: root, stdio: 'inherit', timeout: 180_000 });
    const npmLocation = process.platform === 'win32'
      ? execFileSync('where.exe', ['npm.cmd'], { encoding: 'utf8' }).split(/\r?\n/).find(Boolean)
      : undefined;
    const npmCli = npmLocation ? join(dirname(npmLocation), 'node_modules', 'npm', 'bin', 'npm-cli.js') : undefined;
    const command = process.platform === 'win32' ? process.execPath : 'npm';
    const args = process.platform === 'win32' ? [npmCli] : [];
    if (process.platform === 'win32' && (!npmCli || !existsSync(npmCli))) throw new Error('Не найден npm CLI рядом с npm.cmd');
    const [packed] = JSON.parse(execFileSync(command,
      [...args, 'pack', '--ignore-scripts', '--json', '--pack-destination', temporary],
      { cwd: root, encoding: 'utf8', timeout: 120_000 }));
    if (!packed?.filename) throw new Error('npm pack не вернул имя архива');
    const archive = join(temporary, packed.filename);
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const consumer = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
    rmSync(installed, { recursive: true, force: true });
    mkdirSync(installed, { recursive: true });
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xzf', archive, '-C', installed, '--strip-components=1'], { timeout: 120_000 });
    const installedManifest = readFileSync(join(installed, 'package.json'));
    if (!installedManifest.equals(readFileSync(join(root, 'package.json')))) {
      throw new Error('Установленный манифест не совпадает с архивом');
    }
    const installedPackage = JSON.parse(installedManifest.toString('utf8'));
    const exportPaths = value => typeof value === 'string' ? [value] : Object.values(value).flatMap(exportPaths);
    const paths = exportPaths(installedPackage.exports);
    for (const path of paths) {
      if (typeof path !== 'string' || !path.startsWith('./') || !existsSync(join(installed, path))) {
        throw new Error(`Не найден экспорт в архиве: ${path}`);
      }
    }
    process.stdout.write(consumer.name + ': установлен ' + manifest.name + '@' + manifest.version + '\n');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
