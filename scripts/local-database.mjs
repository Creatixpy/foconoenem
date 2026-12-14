// Keep development-only prerequisites out of the migration history used by db push.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const benchmarking = process.argv[2] === '--benchmark';
const testing = benchmarking || process.argv[2] === '--test';
const id = testing ? `aprovia-test-${randomUUID().slice(0, 18)}` : 'aprovia-dev';
const workdir = testing ? mkdtempSync(join(tmpdir(), 'aprovia-')) : resolve('.local', id);
const project = join(workdir, 'supabase');
const migrations = join(project, 'migrations');
const binding = 'com.docker.network.bridge.host_binding_ipv4';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

const exclusions = 'studio,imgproxy,logflare,edge-runtime,vector,realtime,storage-api,postgres-meta,supavisor';
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SUPABASE_')));

function supabase(...args) {
  execFileSync('supabase', [...args, '--workdir', workdir], {
    stdio: ['ignore', args[0] === 'db' ? 'inherit' : 'ignore', 'inherit'],
    env: localEnv,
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
${benchmarking ? '[api]\nport = 54331\n[local_smtp]\nport = 54334' : ''}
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
  if (testing && !benchmarking) copyMigrations('tests/database');

  // The CLI publishes ports through Docker. Bind them to loopback only.
  if (!docker('network', 'ls', '--format', '{{.Name}}').split('\n').includes(id)) {
    docker('network', 'create', '--opt', `${binding}=127.0.0.1`, id);
  }
  if (JSON.parse(docker('network', 'inspect', id))[0].Options[binding] !== '127.0.0.1') {
    throw new Error('Local database requires a loopback Docker network.');
  }

  if (benchmarking) {
    supabase('start', '--network-id', id, '-x', exclusions);
    const status = JSON.parse(execFileSync('supabase', ['status', '--workdir', workdir, '-o', 'json'], {
      encoding: 'utf8', env: localEnv,
    }));
    if (status.API_URL !== 'http://127.0.0.1:54331' || !status.SERVICE_ROLE_KEY || !status.ANON_KEY) {
      throw new Error('Missing disposable benchmark stack.');
    }
    execFileSync('vitest', ['run', 'tests/benchmark/quiz.test.ts', '--disableConsoleIntercept'], {
      stdio: 'inherit',
      env: {
        ...localEnv,
        QUIZ_CREATION_PAUSED: 'false',
        SUPABASE_URL: status.API_URL,
        SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
        SUPABASE_ANON_KEY: status.ANON_KEY,
      },
    });
  } else if (testing) {
    supabase('db', 'start', '--network-id', id);
    supabase('db', 'query', '--file', resolve('tests/database/verify.sql'));
    console.log('Database initialization and upgrade checks passed.');
  } else {
    supabase('start', '--network-id', id, '-x', exclusions);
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
