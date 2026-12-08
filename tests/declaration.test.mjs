// The declaration schema against the conformance cases, the Dimina names and
// the matching rules.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  appIdOf,
  declarationProblems,
  globMatch,
  indexProblems,
  localize,
  matchOf,
  txtRuleMatches,
  txtRules,
  versionCodeOf,
} from '../tools/lib/standard.mjs';

const { cases } = JSON.parse(
  readFileSync(new URL('./fixtures/declaration_cases.json', import.meta.url), 'utf8'),
);

test('there are conformance cases of both kinds, each with a unique name', () => {
  assert.ok(cases.filter((c) => c.valid).length >= 10);
  assert.ok(cases.filter((c) => !c.valid).length >= 80);
  assert.equal(new Set(cases.map((c) => c.name)).size, cases.length);
});

for (const { name, valid, declaration, at } of cases) {
  test(`conformance: ${name}`, () => {
    const problems = declarationProblems(declaration);
    if (valid) {
      assert.deepEqual(problems, []);
      return;
    }
    assert.notEqual(problems.length, 0, 'the declaration must be refused');
    assert.equal(typeof at, 'string', 'an invalid case says where the problem is');
    assert.ok(
      problems.some((problem) => problem.at === at || problem.at.startsWith(`${at}/`)),
      `a problem at ${at || '(the declaration)'} is expected, got ${JSON.stringify(problems)}`,
    );
  });
}

const minimal = cases.find((c) => c.name === 'minimal').declaration;

test('the repository validator reports members the standard does not define', () => {
  const declaration = { ...minimal, mdnsType: '_typo._tcp', match: { openwith: {} } };
  assert.deepEqual(declarationProblems(declaration), []);
  const problems = declarationProblems(declaration, { closed: true });
  assert.deepEqual(problems.map((problem) => problem.at).sort(), ['/match/openwith', '/mdnsType']);
});

test('the repository validator accepts every valid case that has only defined members', () => {
  for (const { name, valid, declaration } of cases) {
    if (!valid || name.includes('does not define')) continue;
    assert.deepEqual(declarationProblems(declaration, { closed: true }), [], name);
  }
});

test('a problem carries the description of the member as a hint', () => {
  const [problem] = declarationProblems({ ...minimal, version: '1.0' });
  assert.equal(problem.at, '/version');
  assert.match(problem.hint, /major\.minor\.patch/);
});

test('the appId is the id with underscores for dots', () => {
  assert.equal(appIdOf('com.example.devices.plug'), 'com_example_devices_plug');
  assert.equal(appIdOf('io.github.user-name.my_plugin2'), 'io_github_user-name_my_plugin2');
  for (const { valid, declaration } of cases) {
    if (valid) assert.match(appIdOf(declaration.id), /^[A-Za-z0-9_-]+$/);
  }
});

test('the versionCode orders like the version and fits a 32-bit integer', () => {
  assert.equal(versionCodeOf('0.0.0'), 0);
  assert.equal(versionCodeOf('1.2.3'), 1_002_003);
  assert.equal(versionCodeOf('999.999.999'), 999_999_999);
  assert.ok(versionCodeOf('1.10.0') > versionCodeOf('1.9.999'));
  assert.ok(versionCodeOf('999.999.999') < 2 ** 31);
});

test('glob: * matches any run of characters, everything else itself', () => {
  assert.ok(globMatch('com.example.plug', 'com.example.plug'));
  assert.ok(!globMatch('com.example.plug', 'com.example.plug2'));
  assert.ok(globMatch('com.example.*', 'com.example.plug'));
  assert.ok(globMatch('com.example.*', 'com.example.'));
  assert.ok(!globMatch('com.example.*', 'com.examples.plug'));
  assert.ok(globMatch('*-v2', 'plug-v2'));
  assert.ok(globMatch('a*b*c', 'a-b-b-c'));
  assert.ok(!globMatch('a*b*c', 'a-c-b'));
  assert.ok(globMatch('*', ''));
  // The other characters of regular expressions have no meaning.
  assert.ok(globMatch('a.b', 'a.b'));
  assert.ok(!globMatch('a.b', 'axb'));
  assert.ok(!globMatch('a+', 'aa'));
  assert.ok(globMatch('v(1)', 'v(1)'));
  // Values are case-sensitive.
  assert.ok(!globMatch('Plug', 'plug'));
});

test('a TXT rule matches when every key matches; keys ignore case', () => {
  const txt = { Model: 'com.example.plug', hw: 'v2', name: 'Plug' };
  assert.ok(txtRuleMatches({ model: 'com.example.plug' }, txt));
  assert.ok(txtRuleMatches({ model: 'com.example.*', hw: 'v2' }, txt));
  assert.ok(!txtRuleMatches({ model: 'com.example.*', hw: 'v3' }, txt));
  assert.ok(!txtRuleMatches({ model: 'com.example.plug', fw: '*' }, txt));
  assert.ok(!txtRuleMatches({}, txt));
});

test('the id of a mini program is its first TXT rule', () => {
  assert.deepEqual(txtRules(minimal), [{ model: minimal.id }]);
  assert.deepEqual(txtRules({ ...minimal, match: { txt: [{ hw: 'v2' }] } }), [
    { model: minimal.id },
    { hw: 'v2' },
  ]);
});

test('the way of matching: TXT first, then the mDNS type, otherwise manual', () => {
  const declaration = { ...minimal, match: { mdnsTypes: ['_plug._tcp'] } };
  assert.equal(matchOf(declaration, { txt: { model: minimal.id }, mdnsType: '_plug._tcp' }), 'txt');
  assert.equal(matchOf(declaration, { txt: {}, mdnsType: '_plug._tcp' }), 'mdnsType');
  assert.equal(matchOf(declaration, { txt: {}, mdnsType: null }), 'manual');
});

test('localize: exact tag, same language, English, anything', () => {
  const name = { en: 'Plug', zh: '插座', 'zh-TW': '插座（繁）' };
  assert.equal(localize(name, 'zh-TW'), '插座（繁）');
  assert.equal(localize(name, 'zh_TW'), '插座（繁）');
  assert.equal(localize(name, 'zh-Hant'), '插座（繁）');
  assert.equal(localize(name, 'zh-CN'), '插座');
  assert.equal(localize(name, 'fr'), 'Plug');
  assert.equal(localize(name, 'sw'), 'Plug');
  assert.equal(localize(name, 'en-GB'), 'Plug');
  assert.equal(localize({ 'pt-BR': 'Tomada' }, 'pt'), 'Tomada');
  assert.equal(localize({ de: 'Stecker' }, 'fr'), 'Stecker');
  assert.equal(localize('Plug', 'zh'), 'Plug');
  assert.equal(localize(undefined, 'zh'), '');
});

test('the index schema requires what a host needs to install a package', () => {
  const entry = {
    declaration: minimal,
    appId: appIdOf(minimal.id),
    versionCode: versionCodeOf(minimal.version),
    package: { path: 'packages/a-1.2.3.zip', sha256: 'a'.repeat(64), size: 10 },
    source: { sha256: 'b'.repeat(64) },
  };
  const index = { indexVersion: 2, generatedAt: '2026-01-01T00:00:00.000Z', plugins: [entry] };
  assert.deepEqual(indexProblems(index), []);
  // A declaration of a later standard may be listed: older hosts skip it.
  assert.deepEqual(
    indexProblems({ ...index, plugins: [{ ...entry, declaration: { ...minimal, apiLevel: 3, later: true } }] }),
    [],
  );
  const at = (changed) => indexProblems(changed).map((problem) => problem.at);
  assert.deepEqual(at({ ...index, indexVersion: 1 }), ['/indexVersion']);
  assert.deepEqual(at({ ...index, plugins: [{ ...entry, package: { ...entry.package, path: '../a.zip' } }] }), [
    '/plugins/0/package/path',
  ]);
  assert.deepEqual(at({ ...index, plugins: [{ ...entry, package: { ...entry.package, sha256: 'ABC' } }] }), [
    '/plugins/0/package/sha256',
  ]);
  assert.deepEqual(at({ ...index, plugins: [{ ...entry, appId: 'a.b' }] }), ['/plugins/0/appId']);
  assert.deepEqual(at({ ...index, plugins: [{ declaration: minimal }] }), ['/plugins/0']);
});
