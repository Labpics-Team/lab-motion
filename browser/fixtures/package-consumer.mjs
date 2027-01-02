import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const windows = process.platform === 'win32';

// На Windows npm.cmd не исполняется через execFileSync. Вызываем CLI через Node.
export function npmPack(directory, root = process.cwd(), timeout = 30_000) {
  const shim = windows ? execFileSync('where.exe', ['npm.cmd'], { encoding: 'utf8', timeout })
    .split(/\r?\n/).find(Boolean) : undefined;
  const cli = shim && join(dirname(shim), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (windows && (!cli || !existsSync(cli))) throw new Error('npm CLI рядом с npm.cmd отсутствует');
  const receipts = JSON.parse(execFileSync(windows ? process.execPath : 'npm', [
    ...(windows ? [cli] : []), 'pack', '--ignore-scripts', '--json', '--pack-destination', directory,
  ], { cwd: root, encoding: 'utf8', timeout }));
  if (!Array.isArray(receipts) || receipts.length !== 1) throw new Error('Expected one npm pack receipt');
  const [packed] = receipts;
  if (!packed?.filename || basename(packed.filename) !== packed.filename) {
    throw new Error('npm pack не вернул одно имя архива');
  }
  return { tarball: join(directory, packed.filename), integrity: packed.integrity };
}

export function runPnpm(cwd, args) {
  const options = { cwd, stdio: 'pipe', timeout: 60_000 };
  if (!windows) return execFileSync('pnpm', args, options);
  // pnpm может быть .cmd или .bat. Передаём пути с пробелами через окружение,
  // а не подставляем их в текст команды cmd.exe.
  const env = { ...process.env };
  const words = args.map((arg, index) => {
    if (/["\r\n]/.test(arg)) throw new Error('Invalid pnpm argument');
    const key = `MOTION_PNPM_ARG_${index}`;
    env[key] = arg;
    return `"%${key}%"`;
  });
  return execSync('pnpm ' + words.join(' '), { ...options, env });
}

export function pnpmPack(root, directory) {
  runPnpm(root, ['pack', '--pack-destination', directory]);
  const archives = readdirSync(directory).filter(name => name.endsWith('.tgz'));
  if (archives.length !== 1) throw new Error('Expected one pnpm archive');
  return join(directory, archives[0]);
}

export function installMotion(directory, tarball = npmPack(directory).tarball) {
  const packageRoot = join(directory, 'node_modules', '@labpics', 'motion');
  rmSync(packageRoot, { recursive: true, force: true });
  mkdirSync(packageRoot, { recursive: true });
  // Ближайший package.json запрещает разрешение bare import в dist самого checkout.
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  // GNU tar из Git Bash принимает D: за имя удалённого узла.
  const tar = windows ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['-xzf', tarball, '-C', packageRoot, '--strip-components=1'], { timeout: 120_000 });
  return packageRoot;
}
