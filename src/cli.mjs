import { createCdpPortProber, resolveDevToolsPortCandidates } from './cdp/port-probe.mjs';
import { ensureLaunchersConfigured } from './launcher/index.mjs';

const cmd = String(process.argv[2] || 'doctor').trim().toLowerCase();

async function runDoctor() {
  console.log(`Antigravity Reveal Doctor (Node ${process.version}, ${process.platform})`);
  const candidates = resolveDevToolsPortCandidates();
  console.log('\nDevToolsActivePort candidates:');
  for (const c of candidates) console.log(`  - ${c}`);

  const prober = createCdpPortProber();
  const report = await prober.discoverTargets();

  console.log(`\nLive CDP ports (${report.livePorts.length}):`);
  for (const p of report.livePorts) console.log(`  - port ${p.port} (${p.filePath})`);

  if (report.staleFiles.length > 0) {
    console.log(`\nStale / unreachable port files (${report.staleFiles.length}):`);
    for (const s of report.staleFiles) {
      console.log(`  - port ${s.port} [${s.reason}] (${s.filePath})`);
    }
  }

  console.log(`\nInjectable Antigravity targets (${report.targets.length}):`);
  for (const t of report.targets) {
    console.log(`  - [${t.kind}] ${t.title || t.url}`);
  }

  if (report.livePorts.length === 0) {
    console.log('\nTip: Launch Antigravity with --remote-debugging-port=0 or run:');
    console.log('  npm run configure-launch');
    if (process.platform === 'darwin') {
      console.log('  open -a "Antigravity" --args --remote-debugging-port=0');
    }
  }
}

async function runConfigureLaunch() {
  const res = await ensureLaunchersConfigured();
  console.log(JSON.stringify(res, null, 2));
}

if (cmd === 'configure-launch') {
  runConfigureLaunch().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runDoctor().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
