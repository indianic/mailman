import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestCommand, helpTag, subcommandsOf } from '../src/cli/main.js';

test('suggestCommand: real-user typo `upgarde` → upgrade', () => {
  assert.equal(suggestCommand('upgarde'), 'upgrade');
});

test('suggestCommand: `stauts` → status, `udpate` → update', () => {
  assert.equal(suggestCommand('stauts'), 'status');
  assert.equal(suggestCommand('udpate'), 'update');
});

test('suggestCommand: nothing plausibly close → null', () => {
  assert.equal(suggestCommand('sendmailnow'), null);
  assert.equal(suggestCommand('xyz'), null);
});

test('suggestCommand: case-insensitive input', () => {
  assert.equal(suggestCommand('STATUS'), 'status');
});

test('help: a group row with commands under it is not labelled "not implemented yet"', () => {
  const names = ['contacts', 'contacts list', 'contacts sync', 'status', 'someday'];
  assert.deepEqual(subcommandsOf('contacts', names), ['contacts list', 'contacts sync']);
  assert.equal(helpTag('contacts', false, names), '');
  assert.equal(helpTag('status', true, names), '');
  // A row with no handler and nothing under it really is unimplemented.
  assert.equal(helpTag('someday', false, names), ' (not implemented yet)');
});
