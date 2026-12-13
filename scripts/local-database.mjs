// Keep development-only prerequisites out of the migration history used by db push.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const testing = process.argv[2] === '--test';
const id = testing ? `aprovia-test-${randomUUID().slice(0, 18)}` : 'aprovia-dev';
const workdir = testing ? mkdtempSync(join(tmpdir(), 'aprovia-')) : resolve('.local', id);
const project = join(workdir, 'supabase');
const migrations = join(project, 'migrations');
const binding = 'com.docker.network.bridge.host_binding_ipv4';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

function supabase(...args) {
  execFileSync('supabase', [...args, '--workdir', workdir], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SUPABASE_'))),
  });
}

function copyMigrations(source) {
  for (const name of readdirSync(source).filter((file) => /^\d+_.*\.sql$/.test(file))) {
    copyFileSync(join(source, name), join(migrations, name));
  }
}

try {
  mkdirSync(migrations, { recursive: true });
  writeFileSync(join(project, 'config.toml'), `project_id = "${id}"
[db]
major_version = 17
port = ${testing ? 54332 : 54322}
[db.seed]
enabled = false
[auth]
site_url = "http://127.0.0.1:3000"
additional_redirect_urls = ["http://localhost:3000/**", "http://127.0.0.1:3000/**"]
`);
  copyMigrations('supabase/development');
  copyMigrations('supabase/migrations');
  if (testing) copyMigrations('tests/database');

  // The CLI publishes ports through Docker. Bind them to loopback only.
  if (!docker('network', 'ls', '--format', '{{.Name}}').split('\n').includes(id)) {
    docker('network', 'create', '--opt', `${binding}=127.0.0.1`, id);
  }
  if (JSON.parse(docker('network', 'inspect', id))[0].Options[binding] !== '127.0.0.1') {
    throw new Error('Local database requires a loopback Docker network.');
  }

  if (testing) {
    supabase('db', 'start', '--network-id', id);
    supabase('db', 'query', '--file', resolve('tests/database/verify.sql'));
    console.log('Database initialization and upgrade checks passed.');
  } else {
    supabase('start', '--network-id', id, '-x', 'studio,imgproxy,logflare,edge-runtime,vector,realtime,storage-api,postgres-meta,supavisor');
    supabase('migration', 'up');
    console.log(`Local credentials: npx supabase status --workdir .local/${id}`);
  }
} finally {
  if (testing) {
    // The test project and network have a fresh, private ID for every run.
    supabase('stop', '--no-backup');
    if (docker('network', 'ls', '--format', '{{.Name}}').split('\n').includes(id)) {
      docker('network', 'rm', id);
    }
    rmSync(workdir, { recursive: true, force: true });
  }
}
