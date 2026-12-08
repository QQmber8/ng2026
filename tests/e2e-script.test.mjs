// Guards tools/e2e.sh against a timing flake (08.12): the score log was read twice right before
// the page reload, in two separate browse calls (LOG1 = the log, NLOG1 = its length). The sim
// phones answer in 0.3-1.5 s, so the open question could close between the two reads: NLOG1
// then counted the new points, LOG1 did not have them, and the after-reload check failed although
// nothing was lost. Rule: the pre-reload snapshot is ONE browse js call (count + log together).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lines = readFileSync(new URL('../tools/e2e.sh', import.meta.url), 'utf8').split(/\r?\n/);

test('e2e: score log before the reload is read in one browse call', () => {
  const reload = lines.findIndex((l) => /^\s*"\$B" reload\b/.test(l));
  assert.ok(reload > 0, 'e2e.sh has a page reload step');
  // the block between the last key press (q2 opens) and the reload
  let from = reload - 1;
  while (from > 0 && !/^\s*key /.test(lines[from])) from--;
  const reads = lines.slice(from + 1, reload).filter((l) => /\$\(js "[^"]*scoreLog/.test(l) && !/^\s*#/.test(l));
  assert.equal(reads.length, 1, `one js read of scoreLog before the reload, found ${reads.length}:\n${reads.join('\n')}`);
  for (const v of ['LOG1', 'NLOG1']) {
    const set = lines.slice(from + 1, reload).filter((l) => new RegExp(`(^|[;\\s])${v}=`).test(l) && !/^\s*#/.test(l));
    assert.equal(set.length, 1, `${v} is set once before the reload`);
    assert.ok(!/\$\(js /.test(set[0]) || set[0] === reads[0], `${v} comes from the single snapshot, not its own browse call: ${set[0]}`);
  }
});
