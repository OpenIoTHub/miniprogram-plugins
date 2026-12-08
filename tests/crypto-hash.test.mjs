// libs/crypto: MD5, SHA-1, SHA-256, SHA-512, HMAC, HKDF and PBKDF2 against
// the vectors of RFC 1321, RFC 3174, FIPS 180-4, RFC 2202, RFC 4231,
// RFC 5869 and RFC 6070, and against node:crypto for many lengths.

import assert from 'node:assert/strict';
import { createHash, createHmac, hkdfSync, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIB = fileURLToPath(new URL('../libs/crypto/', import.meta.url));

/** Loads libs/crypto as a mini program does: CommonJS files with relative requires. */
function loadCrypto(entry = 'index.js') {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const source = readFileSync(file, 'utf8');
    vm.runInThisContext(`(function (require, module, exports) {${source}\n})`, { filename: file })(
      (request) => load(path.resolve(path.dirname(file), request)),
      module,
      module.exports,
    );
    return module.exports;
  }
  return load(path.join(LIB, entry));
}

const lib = loadCrypto();

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
const ascii = (text) => new Uint8Array(Buffer.from(text, 'latin1'));
const filled = (byte, length) => new Uint8Array(length).fill(byte);

test('MD5: the RFC 1321 test suite', () => {
  const cases = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
    ['1234567890'.repeat(8), '57edf4a22be3c955ac49da2e2107b67a'],
  ];
  for (const [message, digest] of cases) assert.equal(hex(lib.md5(ascii(message))), digest, message);
});

test('SHA-1: the RFC 3174 tests', () => {
  assert.equal(hex(lib.sha1(ascii('abc'))), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(
    hex(lib.sha1(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '84983e441c3bd26ebaae4aa1f95129e5e54670f1',
  );
  const million = lib.sha1.create();
  const chunk = filled(0x61, 1000);
  for (let i = 0; i < 1000; i++) million.update(chunk);
  assert.equal(hex(million.digest()), '34aa973cd4c4daa4f61eeb2bdbad27316534016f');
  assert.equal(
    hex(lib.sha1(ascii('0123456701234567012345670123456701234567012345670123456701234567'.repeat(10)))),
    'dea356a2cddd90c7a7ecedc5ebb563934f460452',
  );
  assert.equal(hex(lib.sha1(new Uint8Array(0))), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
});

test('SHA-256: the FIPS 180-4 examples', () => {
  assert.equal(hex(lib.sha256(ascii(''))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hex(lib.sha256(ascii('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    hex(lib.sha256(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  const million = lib.sha256.create();
  for (let i = 0; i < 1000; i++) million.update(filled(0x61, 1000));
  assert.equal(hex(million.digest()), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});

test('SHA-512: the FIPS 180-4 examples', () => {
  assert.equal(
    hex(lib.sha512(ascii(''))),
    'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e',
  );
  assert.equal(
    hex(lib.sha512(ascii('abc'))),
    'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
  );
  assert.equal(
    hex(
      lib.sha512(
        ascii(
          'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
        ),
      ),
    ),
    '8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909',
  );
  const million = lib.sha512.create();
  for (let i = 0; i < 1000; i++) million.update(filled(0x61, 1000));
  assert.equal(
    hex(million.digest()),
    'e718483d0ce769644e2e42c7bc15b4638e1f98b13b2044285632a803afa973ebde0ff244877ea60a4cb0432ce577c31beb009c5c2c49aa2e4eadb217ad8cc09b',
  );
});

test('every hash matches node:crypto at every length up to 300 bytes, in one piece and in pieces', () => {
  const data = new Uint8Array(randomBytes(300));
  for (const name of ['md5', 'sha1', 'sha256', 'sha512']) {
    for (let length = 0; length <= 300; length++) {
      const message = data.subarray(0, length);
      const expected = createHash(name).update(message).digest('hex');
      assert.equal(hex(lib[name](message)), expected, `${name} ${length}`);
      const split = length >> 1;
      const pieces = lib[name].create().update(message.subarray(0, split)).update(message.subarray(split));
      assert.equal(hex(pieces.digest()), expected, `${name} ${length} in two pieces`);
    }
  }
});

test('hash objects: sizes, names, clone, and no use after digest', () => {
  assert.deepEqual(
    ['md5', 'sha1', 'sha256', 'sha512'].map((name) => [lib[name].algorithm, lib[name].blockSize, lib[name].outputSize]),
    [
      ['md5', 64, 16],
      ['sha1', 64, 20],
      ['sha256', 64, 32],
      ['sha512', 128, 64],
    ],
  );
  const running = lib.sha256.create().update('hello ');
  const copy = running.clone();
  assert.equal(hex(running.update('world').digest()), createHash('sha256').update('hello world').digest('hex'));
  assert.equal(hex(copy.update('there').digest()), createHash('sha256').update('hello there').digest('hex'));
  assert.throws(() => running.digest(), { code: 'bad_state' });
  assert.throws(() => running.update('x'), { code: 'bad_state' });
  assert.equal(hex(lib.sha256('插座')), createHash('sha256').update('插座', 'utf8').digest('hex'));
});

test('HMAC-MD5 and HMAC-SHA-1: RFC 2202', () => {
  const md5 = [
    [filled(0x0b, 16), ascii('Hi There'), '9294727a3638bb1c13f48ef8158bfc9d'],
    [ascii('Jefe'), ascii('what do ya want for nothing?'), '750c783e6ab0b503eaa86e310a5db738'],
    [filled(0xaa, 16), filled(0xdd, 50), '56be34521d144c88dbb8c733f0e8b3f6'],
    [unhex('0102030405060708090a0b0c0d0e0f10111213141516171819'), filled(0xcd, 50), '697eaf0aca3a3aea3a75164746ffaa79'],
    [filled(0x0c, 16), ascii('Test With Truncation'), '56461ef2342edc00f9bab995690efd4c'],
    [filled(0xaa, 80), ascii('Test Using Larger Than Block-Size Key - Hash Key First'), '6b1ab7fe4bd7bf8f0b62e6ce61b9d0cd'],
    [
      filled(0xaa, 80),
      ascii('Test Using Larger Than Block-Size Key and Larger Than One Block-Size Data'),
      '6f630fad67cda0ee1fb1f562db3aa53e',
    ],
  ];
  for (const [key, data, mac] of md5) assert.equal(hex(lib.hmac(lib.md5, key, data)), mac);
  const sha1 = [
    [filled(0x0b, 20), ascii('Hi There'), 'b617318655057264e28bc0b6fb378c8ef146be00'],
    [ascii('Jefe'), ascii('what do ya want for nothing?'), 'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79'],
    [filled(0xaa, 20), filled(0xdd, 50), '125d7342b9ac11cd91a39af48aa17b4f63f175d3'],
    [unhex('0102030405060708090a0b0c0d0e0f10111213141516171819'), filled(0xcd, 50), '4c9007f4026250c6bc8414f9bf50c86c2d7235da'],
    [filled(0x0c, 20), ascii('Test With Truncation'), '4c1a03424b55e07fe7f27be1d58bb9324a9a5a04'],
    [filled(0xaa, 80), ascii('Test Using Larger Than Block-Size Key - Hash Key First'), 'aa4ae5e15272d00e95705637ce8a3b55ed402112'],
  ];
  for (const [key, data, mac] of sha1) assert.equal(hex(lib.hmac('sha1', key, data)), mac);
});

test('HMAC-SHA-256 and HMAC-SHA-512: RFC 4231', () => {
  const longKey = filled(0xaa, 131);
  const cases = [
    {
      key: filled(0x0b, 20),
      data: ascii('Hi There'),
      sha256: 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
      sha512:
        '87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854',
    },
    {
      key: ascii('Jefe'),
      data: ascii('what do ya want for nothing?'),
      sha256: '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
      sha512:
        '164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737',
    },
    {
      key: filled(0xaa, 20),
      data: filled(0xdd, 50),
      sha256: '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
      sha512:
        'fa73b0089d56a284efb0f0756c890be9b1b5dbdd8ee81a3655f83e33b2279d39bf3e848279a722c806b485a47e67c807b946a337bee8942674278859e13292fb',
    },
    {
      key: unhex('0102030405060708090a0b0c0d0e0f10111213141516171819'),
      data: filled(0xcd, 50),
      sha256: '82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b',
      sha512:
        'b0ba465637458c6990e5a8c5f61d4af7e576d97ff94b872de76f8050361ee3dba91ca5c11aa25eb4d679275cc5788063a5f19741120c4f2de2adebeb10a298dd',
    },
    {
      key: filled(0x0c, 20),
      data: ascii('Test With Truncation'),
      truncate: 16,
      sha256: 'a3b6167473100ee06e0c796c2955552b',
      sha512: '415fad6271580a531d4179bc891d87a6',
    },
    {
      key: longKey,
      data: ascii('Test Using Larger Than Block-Size Key - Hash Key First'),
      sha256: '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
      sha512:
        '80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598',
    },
    {
      key: longKey,
      data: ascii(
        'This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.',
      ),
      sha256: '9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2',
      sha512:
        'e37b6a775dc87dbaa4dfa9f96e5e3ffddebd71f8867289865df5a32d20cdc944b6022cac3c4982b10d5eeb55c3e4de15134676fb6de0446065c97440fa8c6a58',
    },
  ];
  for (const [index, item] of cases.entries()) {
    for (const name of ['sha256', 'sha512']) {
      let mac = lib.hmac(lib[name], item.key, item.data);
      if (item.truncate) mac = mac.subarray(0, item.truncate);
      assert.equal(hex(mac), item[name], `test case ${index + 1} ${name}`);
    }
  }
});

test('HMAC matches node:crypto for keys around the block size, also incrementally', () => {
  const data = new Uint8Array(randomBytes(200));
  for (const name of ['md5', 'sha1', 'sha256', 'sha512']) {
    for (const keyLength of [0, 1, 31, 32, 63, 64, 65, 127, 128, 129, 200]) {
      const key = new Uint8Array(randomBytes(keyLength));
      const expected = createHmac(name, key).update(data).digest('hex');
      assert.equal(hex(lib.hmac(name, key, data)), expected, `${name} key ${keyLength}`);
      const running = lib.hmac.create(lib[name], key).update(data.subarray(0, 77)).update(data.subarray(77));
      assert.equal(hex(running.digest()), expected);
    }
  }
});

test('HKDF: RFC 5869 test cases 1 to 5', () => {
  const range = (from, to) => Uint8Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const cases = [
    {
      hash: 'sha256',
      ikm: filled(0x0b, 22),
      salt: range(0x00, 0x0c),
      info: range(0xf0, 0xf9),
      length: 42,
      prk: '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5',
      okm: '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    },
    {
      hash: 'sha256',
      ikm: range(0x00, 0x4f),
      salt: range(0x60, 0xaf),
      info: range(0xb0, 0xff),
      length: 82,
      prk: '06a6b88c5853361a06104c9ceb35b45cef760014904671014a193f40c15fc244',
      okm:
        'b11e398dc80327a1c8e7f78c596a49344f012eda2d4efad8a050cc4c19afa97c59045a99cac7827271cb41c65e590e09da3275600c2f09b8367793a9aca3db71cc30c58179ec3e87c14c01d5c1f3434f1d87',
    },
    {
      hash: 'sha256',
      ikm: filled(0x0b, 22),
      salt: new Uint8Array(0),
      info: new Uint8Array(0),
      length: 42,
      prk: '19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04',
      okm: '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
    },
    {
      hash: 'sha1',
      ikm: filled(0x0b, 11),
      salt: range(0x00, 0x0c),
      info: range(0xf0, 0xf9),
      length: 42,
      prk: '9b6c18c432a7bf8f0e71c8eb88f4b30baa2ba243',
      okm: '085a01ea1b10f36933068b56efa5ad81a4f14b822f5b091568a9cdd4f155fda2c22e422478d305f3f896',
    },
    {
      hash: 'sha1',
      ikm: range(0x00, 0x4f),
      salt: range(0x60, 0xaf),
      info: range(0xb0, 0xff),
      length: 82,
      prk: '8adae09a2a307059478d309b26c4115a224cfaf6',
      okm:
        '0bd770a74d1160f7c9f12cd5912a06ebff6adcae899d92191fe4305673ba2ffe8fa3f1a4e5ad79f3f334b3b202b2173c486ea37ce3d397ed034c7f9dfeb15c5e927336d0441f4c4300e2cff0d0900b52d3b4',
    },
  ];
  for (const [index, item] of cases.entries()) {
    const prk = lib.hkdf.extract(item.hash, item.salt, item.ikm);
    assert.equal(hex(prk), item.prk, `test case ${index + 1} PRK`);
    assert.equal(hex(lib.hkdf.expand(item.hash, prk, item.info, item.length)), item.okm, `test case ${index + 1} OKM`);
    assert.equal(hex(lib.hkdf(item.hash, item.ikm, item.salt, item.info, item.length)), item.okm);
  }
});

test('HKDF-SHA-512 matches node:crypto, as HomeKit uses it', () => {
  const ikm = new Uint8Array(randomBytes(384));
  for (const [salt, info] of [
    ['Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info'],
    ['Control-Salt', 'Control-Write-Encryption-Key'],
    ['', ''],
  ]) {
    for (const length of [1, 32, 64, 65, 200]) {
      const expected = Buffer.from(hkdfSync('sha512', ikm, Buffer.from(salt), Buffer.from(info), length));
      assert.equal(hex(lib.hkdf(lib.sha512, ikm, salt, info, length)), hex(expected), `${salt} ${length}`);
    }
  }
  assert.throws(() => lib.hkdf('sha256', ikm, '', '', 255 * 32 + 1), { code: 'bad_length' });
});

test('PBKDF2-HMAC-SHA-1: RFC 6070 (without the 16777216-iteration case)', () => {
  const cases = [
    ['password', 'salt', 1, 20, '0c60c80f961f0e71f3a9b524af6012062fe037a6'],
    ['password', 'salt', 2, 20, 'ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957'],
    ['password', 'salt', 4096, 20, '4b007901b765489abead49d926f721d065a429c1'],
    [
      'passwordPASSWORDpassword',
      'saltSALTsaltSALTsaltSALTsaltSALTsalt',
      4096,
      25,
      '3d2eec4fe41c849b80c8d83662c0e44a8b291a964cf2f07038',
    ],
    ['pass\0word', 'sa\0lt', 4096, 16, '56fa6aa75548099dcc37d7f03425e0c3'],
  ];
  for (const [password, salt, iterations, length, dk] of cases) {
    assert.equal(hex(lib.pbkdf2('sha1', ascii(password), ascii(salt), iterations, length)), dk, `${password} ${iterations}`);
  }
});

test('PBKDF2 matches node:crypto for SHA-256 and SHA-512', () => {
  for (const name of ['sha256', 'sha512']) {
    for (const [iterations, length] of [
      [1, 32],
      [2, 64],
      [1000, 100],
    ]) {
      const expected = pbkdf2Sync('secret', 'NaCl', iterations, length, name).toString('hex');
      assert.equal(hex(lib.pbkdf2(name, 'secret', 'NaCl', iterations, length)), expected, `${name} ${iterations}`);
    }
  }
});

test('the byte helpers', () => {
  const { bytes } = lib;
  assert.equal(bytes.toHex(bytes.fromHex('00 ff 10\nAB')), '00ff10ab');
  assert.throws(() => bytes.fromHex('abc'), { code: 'bad_input' });
  for (let length = 0; length < 40; length++) {
    const data = new Uint8Array(randomBytes(length));
    assert.equal(bytes.toBase64(data), Buffer.from(data).toString('base64'));
    assert.equal(hex(bytes.fromBase64(Buffer.from(data).toString('base64'))), hex(data));
    assert.equal(hex(bytes.fromBase64(Buffer.from(data).toString('base64url'))), hex(data));
  }
  assert.equal(hex(bytes.fromBase64(' QUJD\nRA== ')), '41424344');
  for (const text of ['', 'abc', 'é', '插座', '😀', 'a\u0000b']) {
    assert.equal(hex(bytes.fromText(text)), Buffer.from(text, 'utf8').toString('hex'));
    assert.equal(bytes.toText(bytes.fromText(text)), text);
  }
  assert.equal(bytes.toText(new Uint8Array([0xc3, 0x41])), '\ufffdA');
  assert.equal(hex(bytes.concat(new Uint8Array([1]), [2, 3], new Uint8Array(0), 'A')), '01020341');
  assert.equal(hex(bytes.concat([new Uint8Array([4]), new Uint8Array([5])])), '0405');
  assert.equal(bytes.equal(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
  assert.equal(bytes.equal(new Uint8Array([1, 2]), new Uint8Array([1, 3])), false);
  assert.equal(bytes.equal(new Uint8Array([1]), new Uint8Array([1, 0])), false);
});

test('single modules load on their own', () => {
  const hash = loadCrypto('hash.js');
  assert.equal(hex(hash.sha256('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
