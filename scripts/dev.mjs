import { spawn } from 'node:child_process';

const procs = [];

function run(name, cmd, args, env = {}) {
  const child = spawn(cmd, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  procs.push(child);
}

console.log('Starting Mirro local dev stack (API + embedded WS + embedded AI worker + Web)...');
run('api', 'node', ['services/api/dist/main.js'], {
  PORT: process.env.PORT ?? '3001',
  EVAL_MODE: process.env.EVAL_MODE ?? 'true',
  EMBEDDED_REALTIME: 'true',
  EMBEDDED_WORKER: 'true',
});
run('web', 'npm', ['run', 'dev', '-w', '@mirro/web']);

function cleanup() {
  for (const p of procs) {
    try {
      p.kill('SIGINT');
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
