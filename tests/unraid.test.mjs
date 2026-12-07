import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(path) {
  const module = { exports: {} };
  vm.runInThisContext(
    `(function (module, exports) {${readFileSync(new URL(path, import.meta.url), 'utf8')}\n})`,
    { filename: path },
  )(module, module.exports);
  return module.exports;
}

const parse = load('../plugins/net.unraid.nas.webpage/utils/parse.js');

const html = `
<span class="state">started</span>
<a class="exec">ddns-go</a>
<span class="hand" id="d837c0f8bd2a"></span>
<span class="docker_readmore">192.168.124.4:9876/TCP</span>
<span class="docker_readmore">/mnt</span>
<span class="state">stopped</span>
<a class="exec">gateway-go</a>
<span class="hand" id="14d211f3b5c7"></span>
<span class="docker_readmore">no published tcp</span>
<span class="docker_readmore">/root</span>
docker.push({name:'ddns-go',id:'d837c0f8bd2a',state:1,pause:0,update:0});
docker.push({name:'gateway-go',id:'14d211f3b5c7',state:0,pause:0,update:0});
`;

test('parses Unraid docker container markup', () => {
  const items = parse.parseContainers(html);
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'ddns-go');
  assert.equal(items[0].id, 'd837c0f8bd2a');
  assert.equal(items[0].port, 9876);
  assert.equal(items[0].running, true);
  assert.equal(items[1].name, 'gateway-go');
  assert.equal(items[1].port, 0);
  assert.equal(items[1].running, false);
});

test('reads the csrf token and the session cookie', () => {
  assert.equal(parse.csrfToken('var csrfToken = "abc";'), 'abc');
  assert.equal(parse.csrfToken('no token'), '');
  assert.equal(
    parse.cookieHeader({ 'Set-Cookie': 'auth=1; Path=/, other=2; HttpOnly' }),
    'auth=1; other=2',
  );
});
