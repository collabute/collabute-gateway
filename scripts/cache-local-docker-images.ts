import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const images = [
  {
    image: 'memgraph/memgraph-mage:3.9.0',
    archive: 'memgraph-mage-3.9.0.tar',
  },
];

const cacheDir = join(process.cwd(), '.docker-images');

function run(command: string, args: string[]): void {
  const proc = Bun.spawnSync([command, ...args], {
    stdout: 'inherit',
    stderr: 'inherit',
  });

  if (!proc.success) {
    throw new Error(`Command failed: ${command} ${args.join(' ')}`);
  }
}

function succeeds(command: string, args: string[]): boolean {
  const proc = Bun.spawnSync([command, ...args], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  return proc.success;
}

mkdirSync(cacheDir, { recursive: true });

for (const item of images) {
  const archivePath = join(cacheDir, item.archive);
  const imageExists = succeeds('docker', ['image', 'inspect', item.image]);

  if (!imageExists && existsSync(archivePath)) {
    console.log(`Loading ${item.image} from ${archivePath}`);
    run('docker', ['load', '--input', archivePath]);
  }

  if (!succeeds('docker', ['image', 'inspect', item.image])) {
    console.log(`Pulling ${item.image}`);
    run('docker', ['pull', item.image]);
  }

  if (!existsSync(archivePath)) {
    console.log(`Saving ${item.image} to ${archivePath}`);
    run('docker', ['save', '--output', archivePath, item.image]);
  } else {
    console.log(`Using cached archive ${archivePath}`);
  }
}
