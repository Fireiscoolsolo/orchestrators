'use strict';
// Unit tests for the helper modules behind oo.cjs: cliargs, workspace attribution, packages and
// reportgen. Pure functions; no process is spawned.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const cliargs = require('../scripts/lib/cliargs.cjs');
const ws = require('../scripts/lib/workspace.cjs');
const packages = require('../scripts/lib/packages.cjs');
const reportgen = require('../scripts/lib/reportgen.cjs');
const store = require('../scripts/lib/store.cjs');

test('parseInitText reads options only before the objective and keeps the objective verbatim', () => {
  const r = cliargs.parseInitText('--mode thorough --max-workers=4\n--plan-only --review-rounds 0 Build  the API --mode fast\n  with --status care\n');
  assert.deepEqual(r.errors, []);
  assert.equal(r.mode, 'thorough');
  assert.equal(r.max_workers, 4);
  assert.equal(r.review_rounds, 0);
  assert.equal(r.plan_only, true);
  assert.equal(r.status, false, '--status after the objective is part of it');
  assert.equal(r.objective, 'Build  the API --mode fast\n  with --status care');

  // regression: flag-like words inside the objective are not options
  let x = cliargs.parseInitText('Add a --mode switch to the CLI');
  assert.deepEqual([x.errors, x.mode, x.objective], [[], null, 'Add a --mode switch to the CLI']);
  x = cliargs.parseInitText('Document the --status flag');
  assert.deepEqual([x.errors, x.status, x.objective], [[], false, 'Document the --status flag']);
  x = cliargs.parseInitText('x --resume');
  assert.deepEqual([x.resume, x.objective], [false, 'x --resume']);
  x = cliargs.parseInitText('x --mode');
  assert.deepEqual([x.errors, x.objective], [[], 'x --mode']);

  // a bare -- ends the options explicitly
  x = cliargs.parseInitText('--mode fast -- --plan-only matters');
  assert.deepEqual([x.mode, x.plan_only, x.objective], ['fast', false, '--plan-only matters']);
  x = cliargs.parseInitText('-- --status');
  assert.deepEqual([x.status, x.objective], [false, '--status']);

  assert.equal(cliargs.parseInitText('--status').status, true);
  assert.equal(cliargs.parseInitText('--resume').resume, true);
  assert.equal(cliargs.parseInitText('--unknown-flag text').objective, '--unknown-flag text', 'an unknown --word starts the objective');
  assert.deepEqual(cliargs.initOptionOf('--mode=fast'), { name: 'mode', inline: 'fast', takesValue: true });
  assert.equal(cliargs.initOptionOf('--'), null);
  assert.equal(cliargs.initOptionOf('--stdin'), null);
});

test('parseInitText reports invalid and missing values among the leading options', () => {
  assert.match(cliargs.parseInitText('--mode turbo x').errors[0], /--mode must be one of/);
  assert.match(cliargs.parseInitText('--max-workers 0 x').errors[0], /--max-workers must be an integer from 1 to 20/);
  assert.match(cliargs.parseInitText('--max-workers 2.5 x').errors[0], /--max-workers/);
  assert.match(cliargs.parseInitText('--review-rounds 11 x').errors[0], /--review-rounds must be an integer from 0 to 10/);
  assert.match(cliargs.parseInitText('--mode').errors[0], /--mode needs a value/);
  const r = cliargs.parseInitText('--mode --plan-only x');
  assert.match(r.errors[0], /--mode needs a value/);
  assert.equal(r.plan_only, true);
  assert.equal(r.objective, 'x');
  assert.match(cliargs.parseInitText('--plan-only=yes x').errors[0], /does not take a value/);
});

test('parseArgv handles values, booleans, = and --; checkAllowed names the bad option', () => {
  const a = cliargs.parseArgv(['A-001', '--kind', 'crash', '--reason=it died', '--stdin', '--', '--not-an-option']);
  assert.deepEqual(a.pos, ['A-001', '--not-an-option']);
  assert.deepEqual(a.opts, { kind: 'crash', reason: 'it died', stdin: true });
  assert.throws(() => cliargs.parseArgv(['--reason']), /--reason needs a value/);
  assert.throws(() => cliargs.parseArgv(['--stdin=1']), /does not take a value/);
  assert.throws(() => cliargs.checkAllowed({ x: 1 }, ['kind'], 'worker-failed'), (e) => e.code === 'USAGE' && /worker-failed does not accept --x \(accepted: --kind\)/.test(e.message));
});

function task(id, status, files, history) {
  return { task_id: id, status, authorized_files: files, history: history || [{ ts: '2026-01-01T00:00:00.000Z', from: null, to: status }] };
}

test('regression: attributeShared never attributes by another task\'s scope, only by content its verified candidate recorded', () => {
  const since = '2026-01-01T00:00:05.000Z';
  const me = task('A-001', 'IMPLEMENTED', ['src/a/', 'src/odd*']);
  // B is in flight and its scope covers src/b.txt and lib/: that alone proves nothing.
  const other = task('B-001', 'RUNNING', ['src/b.txt', 'lib/']);
  // C verified a candidate that recorded src/c.txt with a known content hash.
  const verified = task('C-001', 'REVIEWING', ['src/c.txt']);
  verified.evidence = { verification: { passed: true, run_at: '2026-01-01T00:00:04.000Z', candidate: { kind: 'shared', files: { 'src/c.txt': 'sha256:cc', 'src/gone.txt': null } } } };
  const current = { version: 2, root: '/p', complete: true, errors: [], odd: ['src/odd\nname'],
    files: { 'src/a/x.js': 'sha256:aa', 'src/b.txt': 'sha256:bb', 'lib/util.js': 'sha256:uu', 'src/c.txt': 'sha256:cc', 'coverage/lcov.info': 'sha256:ll', 'stray.txt': 'sha256:ss', 'src/odd\nname': 'sha256:oo' } };
  const cmp = { ok: true, problems: [], changed: ['coverage/lcov.info', 'lib/util.js', 'src/a/x.js', 'src/b.txt', 'src/c.txt', 'src/gone.txt', 'src/odd\nname', 'stray.txt'].sort() };
  const r = ws.attributeShared(me, cmp, current, { tasks: [me, other, verified], generated: ['coverage/'] });
  assert.deepEqual(r.own, ['src/a/x.js']);
  assert.deepEqual(r.generated, ['coverage/lcov.info']);
  assert.deepEqual(r.ignored.map((x) => [x.file, x.owner]), [['src/c.txt', 'C-001'], ['src/gone.txt', 'C-001']]);
  assert.match(r.ignored[0].basis, /content recorded by the verified candidate of C-001/);
  assert.deepEqual(r.violations.sort(), ['lib/util.js', 'src/b.txt', 'src/odd\nname', 'stray.txt'].sort(), 'in-flight B\'s scope does not excuse b.txt or lib/; an odd name is never matched by a scope');
  assert.equal(r.ok, false);

  // Same path, different content than C recorded: a violation.
  const tampered = Object.assign({}, current, { files: Object.assign({}, current.files, { 'src/c.txt': 'sha256:other' }) });
  assert.ok(ws.attributeShared(me, { ok: true, problems: [], changed: ['src/c.txt'] }, tampered, { tasks: [verified] }).violations.includes('src/c.txt'));
  // Incomplete evidence is never read as "no change".
  assert.throws(() => ws.attributeShared(me, { ok: false, problems: ['the current snapshot is incomplete: src (EACCES)'], changed: [] }, current, {}), (e) => e.code === 'EVIDENCE_INCOMPLETE');
  assert.equal(ws.statusAt(other, since), 'RUNNING');
  assert.equal(ws.ownedWorkSince(task('D-001', 'COMPLETED', [], [{ ts: '2026-01-01T00:00:01.000Z', from: 'INTEGRATING', to: 'COMPLETED' }]), since), false);
});

test('snapshotIgnore lists git data, node_modules, agent worktrees, the state directory and the inbox', () => {
  const paths = store.resolvePaths({ projectDir: path.join(path.sep, 'p') });
  assert.deepEqual(ws.snapshotIgnore(paths), ['.git', 'node_modules', '.claude/worktrees', '.claude/opus-orchestrator', '.opus-inbox']);
  const outside = store.resolvePaths({ projectDir: path.join(path.sep, 'p'), stateDir: path.join(path.sep, 'elsewhere') });
  assert.deepEqual(ws.snapshotIgnore(outside), ['.git', 'node_modules', '.claude/worktrees', '.opus-inbox']);
});

const T = {
  task_id: 'A-001', title: 'Title', objective: 'Do it.', context: '', authorized_files: [], dependencies: [],
  acceptance_criteria: ['one', 'two'], deliverables: [], verification: [], verification_commands: [], constraints: [],
  tool_permissions: [], routing: { role: 'research-worker' }, review_round: 1,
};

test('workerPackage: read-only task, correction section, report template with one entry per criterion', () => {
  const text = packages.workerPackage(Object.assign({}, T, {
    correction: { round: 1, failure: 'f', evidence: 'e', expected_behavior: 'x', required_change: 'r', scope: [], verification: ['npm test'], strategy_change: 's' },
  }), { brief: 'Investigate.', agent: 'opus-researcher', workspace: { mode: 'shared', workDir: '/p' } });
  assert.match(text, /## Authorized files\nRead-only task: do not create, modify or delete any file\./);
  assert.match(text, /## Role\nresearch-worker \(agent opus-researcher\)\. Investigate\./);
  assert.match(text, /## Correction request \(round 1\)\n[\s\S]*- Strategy change: s/);
  assert.match(text, /Shared workspace: read files in \/p/);
  assert.equal((text.match(/ {2}- met: true/g) || []).length, 2);
  const order = ['## Workspace', '## Correction request', '## Report format'].map((s) => text.indexOf(s));
  assert.ok(order[0] < order[1] && order[1] < order[2]);
  const iso = packages.workerPackage(T, { workspace: { mode: 'isolated', integrationHead: 'abc123', integrationBranch: 'opus-orch/x/integration' } });
  assert.match(iso, /Before anything else run: git merge --no-edit abc123/);
  const ro = packages.workerPackage(T, { workspace: { mode: 'readonly', workDir: '/int' } });
  assert.match(ro, /Read the files in \/int: the integration worktree/);
});

test('shortPrompt and agentCallLine', () => {
  assert.equal(packages.shortPrompt('/r/p.md', null), 'Read the file /r/p.md and carry out the task package in it exactly. It is your complete brief. End with the report block it specifies.');
  assert.match(packages.shortPrompt('/r/p.md', '/s/agents/a.md'), /^First read \/s\/agents\/a\.md and follow it as your role definition\. Then read the file \/r\/p\.md/);
  assert.equal(packages.agentCallLine({ subagentType: 'x', model: 'haiku', isolation: 'worktree', description: 'A "q"' }), 'Agent call: subagent_type=x | model=haiku | isolation=worktree | description="A \\"q\\""');
  assert.equal(packages.describeTask({ task_id: 'A-001', title: 'x'.repeat(100) }).length, 60);
});

test('reportgen prints a dollar cost only when a measured cost was recorded', () => {
  assert.equal(reportgen.costText({ cost_usd: null, cost_measured: false }), 'not measured');
  assert.equal(reportgen.costText({ cost_usd: 1.5, cost_measured: false }), 'not measured');
  assert.equal(reportgen.costText({ cost_usd: 1.5, cost_measured: true }), '$1.50 (measured)');
  assert.equal(reportgen.tokensText({ tokens: { total: 9 }, tokens_measured: false }), 'not measured');
  assert.equal(reportgen.overallStatus([{ status: 'COMPLETED' }, { status: 'CANCELLED' }]), 'PARTIAL');
  assert.equal(reportgen.overallStatus([{ status: 'COMPLETED' }]), 'COMPLETE');
  assert.equal(reportgen.overallStatus([{ status: 'FAILED' }]), 'FAILED');
  const run = { run_id: 'r', objective: 'o', usage: { cost_measured: false }, workspace: { strategy: 'shared' } };
  const tasks = [{ task_id: 'A-001', title: 't', status: 'REVIEWING', evidence: { verification: { passed: false, commands: [], reasons: ['x'] } } }];
  const r = reportgen.finalReport(run, tasks, { now: 'n' });
  assert.match(r.text, /- A-001 t: verification FAILED/);
  assert.match(r.text, /## Verified tasks\n\nNone\./);
  assert.doesNotMatch(r.text, /\$/);
  assert.match(r.text, /- The run has not been delivered: oo deliver has not confirmed/);
  assert.match(r.text, /## Decisions\n\n- None recorded\./);
  const withDecisions = reportgen.finalReport({ ...run, delivered: true, decisions: [{ ts: 't1', text: 'oo deliver refused for\nA-001' }] }, tasks, { now: 'n' });
  assert.match(withDecisions.text, /## Decisions\n\n- t1 oo deliver refused for A-001/);
  assert.doesNotMatch(withDecisions.text, /has not been delivered/);
});
