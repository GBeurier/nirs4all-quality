import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertMethodsRuntime } from '../src/engine/methodsCohort.ts';

test('admit the selected owner series and compatible patches', () => {
  assert.doesNotThrow(() => assertMethodsRuntime('1.11.0+abi.2.32.0', [2, 32, 0]));
  assert.doesNotThrow(() => assertMethodsRuntime('1.11.1', [2, 32, 0]));
});
test('refuse earlier public cohorts outside the qualified delivery floor', () => {
  assert.throws(() => assertMethodsRuntime('1.5.1+abi.2.24.0', [2, 24, 0]), /requires Methods >=1\.11\.0/);
  assert.throws(() => assertMethodsRuntime('1.10.0+abi.2.32.0', [2, 32, 0]), /requires Methods >=1\.11\.0/);
});
test('a relabeled package cannot hide an older binary ABI', () => {
  assert.throws(() => assertMethodsRuntime('1.11.0', [2, 24, 0]), /ABI/);
  assert.throws(() => assertMethodsRuntime('1.11.0', [2, 31, 0]), /ABI/);
});
test('unqualified minor or major series and unknown identities are refused', () => {
  for (const [version, abi] of [['1.12.0', [2,32,0]], ['2.0.0', [2,32,0]], ['1.11.0', [3,0,0]], ['unknown', [2,32,0]], ['1.11.0', []]]) {
    assert.throws(() => assertMethodsRuntime(version, abi));
  }
});
