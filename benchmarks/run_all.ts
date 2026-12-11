import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

function runBenchScript(scriptName: string, extraArgs: string[] = []) {
  const tsxCli = path.resolve(__dirname, '../backend/node_modules/tsx/dist/cli.mjs');
  const dotenvCfg = path.resolve(__dirname, '../backend/node_modules/dotenv/config');
  const scriptPath = path.resolve(__dirname, scriptName);
  const envPath = path.resolve(__dirname, '../backend/.env');

  console.log(`\n>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>`);
  console.log(`RUNNING: ${scriptName} ${extraArgs.join(' ')}`);
  console.log(`>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>`);

  const res = spawnSync(
    process.execPath,
    [tsxCli, '-r', dotenvCfg, scriptPath, `dotenv_config_path=${envPath}`, ...extraArgs],
    {
      cwd: __dirname,
      stdio: 'inherit',
      env: { ...process.env, DOTENV_CONFIG_PATH: envPath },
    }
  );

  if (res.status !== 0) {
    throw new Error(`${scriptName} exited with status ${res.status}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const aiRunsArg = args.find((a) => a.startsWith('--ai-runs=')) || '--ai-runs=3';
  const aiRuns = aiRunsArg.split('=')[1];

  runBenchScript('01_vrp_benchmark.ts');
  runBenchScript('02_realtime_gps_benchmark.ts');
  runBenchScript('03_ai_assistant_benchmark.ts', [`--runs=${aiRuns}`]);

  const outDir = path.resolve(__dirname, 'results');
  const files = ['latest_vrp.md', 'latest_gps.md', 'latest_ai.md'];
  const combined = files
    .map((f) => {
      const p = path.join(outDir, f);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : '';
    })
    .filter(Boolean)
    .join('\n\n---\n\n');

  fs.writeFileSync(path.join(outDir, 'SUMMARY_ALL_BENCHMARKS.md'), combined, 'utf-8');
  console.log(`\nHOAN TAT TOAN BO! Xem tong hop tai benchmarks/results/SUMMARY_ALL_BENCHMARKS.md`);
}

main().catch((err) => {
  console.error('run_all failed:', err);
  process.exit(1);
});
