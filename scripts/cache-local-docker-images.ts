import { spawnSync } from 'node:child_process';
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
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
  });

  if (result.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(' ')}`);
  }
}

function succeeds(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, {
    stdio: 'ignore',
    env: process.env,
  });
  return result.status === 0;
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
