import { runtimeConfigurationIssues } from '../src/server/infrastructure/runtime-config.ts';
const mode = process.argv[2] ?? 'worker';
if (!['worker','app'].includes(mode) || process.argv.length > 3) { console.error('Usage: check-runtime-config.ts [worker|app]');process.exitCode=1; }
else {
  const issues=runtimeConfigurationIssues(process.env,mode as 'worker'|'app');
  console.info(JSON.stringify({mode,status:issues.length?'FAILED':'PASS',issues}));
  if(issues.length)process.exitCode=1;
}
