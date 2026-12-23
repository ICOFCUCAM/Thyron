#!/usr/bin/env node
/**
 * node tools/idp-conformance/src/cli.mjs --profile FILE [--probe] [--evaluate-at now|issue] [--json FILE] [--allow-loopback-http]
 *
 * Exit status: 0 when no check failed (requirements needing evidence are
 * listed, not failed), 1 when a check failed, 2 when the profile or the
 * command is wrong. The report never contains a token.
 */
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { formatReport, readProfile, runConformance } from './check.mjs';

async function main() {
  let args;
  try {
    ({ values: args } = parseArgs({ options: {
      profile: { type: 'string' }, probe: { type: 'boolean', default: false }, 'evaluate-at': { type: 'string', default: 'now' },
      json: { type: 'string' }, 'allow-loopback-http': { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
    } }));
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  if (args.help || !args.profile) {
    console.error('usage: cli.mjs --profile FILE [--probe] [--evaluate-at now|issue] [--json FILE] [--allow-loopback-http]');
    return args.help ? 0 : 2;
  }
  let profile;
  try { profile = await readProfile(args.profile); } catch (e) {
    console.error(e.message);
    return 2;
  }
  let report;
  try {
    report = await runConformance(profile, { probe: args.probe, evaluateAt: args['evaluate-at'], allowLoopbackHttp: args['allow-loopback-http'] });
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  console.log(formatReport(report));
  if (args.json) await writeFile(args.json, JSON.stringify(report, null, 2) + '\n', { mode: 0o644 });
  return report.summary.fail > 0 ? 1 : 0;
}

process.exitCode = await main();
