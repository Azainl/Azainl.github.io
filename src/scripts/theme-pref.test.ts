import assert from 'node:assert/strict';
import test from 'node:test';
import { isThemePref, resolvePref } from './theme-pref.ts';

test('只接受 light 和 dark 作为显式主题偏好', () => {
  assert.equal(isThemePref('light'), true);
  assert.equal(isThemePref('dark'), true);
  assert.equal(isThemePref(null), false);
  assert.equal(isThemePref('system'), false);
  assert.equal(isThemePref('DARK'), false);
});

test('合法显式偏好优先于系统偏好', () => {
  assert.equal(resolvePref('light', true), 'light');
  assert.equal(resolvePref('dark', false), 'dark');
});

test('没有合法显式偏好时跟随系统', () => {
  assert.equal(resolvePref(null, false), 'light');
  assert.equal(resolvePref(null, true), 'dark');
  assert.equal(resolvePref('invalid', false), 'light');
  assert.equal(resolvePref('invalid', true), 'dark');
});
