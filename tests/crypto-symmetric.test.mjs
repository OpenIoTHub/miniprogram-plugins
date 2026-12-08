// libs/crypto: AES (FIPS 197) with ECB, CBC and CTR (NIST SP 800-38A), GCM
// (NIST CAVP vectors as carried by Go's crypto/cipher tests), CCM (RFC 3610,
// SP 800-38C), and ChaCha20, Poly1305 and ChaCha20-Poly1305 (RFC 8439), plus
// cross-checks against node:crypto.

import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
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
const { aes } = lib;

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
const random = (length) => new Uint8Array(randomBytes(length));
const flip = (bytes, index) => {
  const copy = new Uint8Array(bytes);
  copy[index] ^= 1;
  return copy;
};

// ---------------------------------------------------------------------- AES

const SP800_38A_PLAINTEXT =
  '6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710';
const KEY128 = '2b7e151628aed2a6abf7158809cf4f3c';
const KEY192 = '8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b';
const KEY256 = '603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4';

test('AES block: FIPS 197 appendices B and C', () => {
  const cases = [
    [KEY128, '3243f6a8885a308d313198a2e0370734', '3925841d02dc09fbdc118597196a0b32'],
    ['000102030405060708090a0b0c0d0e0f', '00112233445566778899aabbccddeeff', '69c4e0d86a7b0430d8cdb78070b4c55a'],
    [
      '000102030405060708090a0b0c0d0e0f1011121314151617',
      '00112233445566778899aabbccddeeff',
      'dda97ca4864cdfe06eaf70a0ec0d7191',
    ],
    [
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
      '00112233445566778899aabbccddeeff',
      '8ea2b7ca516745bfeafc49904b496089',
    ],
  ];
  for (const [key, plaintext, ciphertext] of cases) {
    const expanded = aes.create(unhex(key));
    const out = new Uint8Array(16);
    expanded.encryptBlock(unhex(plaintext), 0, out, 0);
    assert.equal(hex(out), ciphertext, key);
    expanded.decryptBlock(unhex(ciphertext), 0, out, 0);
    assert.equal(hex(out), plaintext, key);
  }
  assert.throws(() => aes.create(new Uint8Array(15)), { code: 'bad_length' });
});

test('AES-ECB: SP 800-38A F.1.1, without padding', () => {
  const expected =
    '3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf43b1cd7f598ece23881b00e3ed0306887b0c785e27e8ad3f8223207104725dd4';
  const ciphertext = aes.ecb.encrypt(unhex(KEY128), unhex(SP800_38A_PLAINTEXT), { padding: false });
  assert.equal(hex(ciphertext), expected);
  assert.equal(hex(aes.ecb.decrypt(unhex(KEY128), ciphertext, { padding: false })), SP800_38A_PLAINTEXT);
  assert.throws(() => aes.ecb.encrypt(unhex(KEY128), new Uint8Array(15), { padding: false }), { code: 'bad_length' });
});

test('AES-CBC: SP 800-38A F.2, without padding', () => {
  const iv = '000102030405060708090a0b0c0d0e0f';
  const cases = [
    [
      KEY128,
      '7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b273bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7',
    ],
    [
      KEY192,
      '4f021db243bc633d7178183a9fa071e8b4d9ada9ad7dedf4e5e738763f69145a571b242012fb7ae07fa9baac3df102e008b0e27988598881d920a9e64f5615cd',
    ],
    [
      KEY256,
      'f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b',
    ],
  ];
  for (const [key, expected] of cases) {
    const ciphertext = aes.cbc.encrypt(unhex(key), unhex(iv), unhex(SP800_38A_PLAINTEXT), { padding: false });
    assert.equal(hex(ciphertext), expected, key);
    assert.equal(hex(aes.cbc.decrypt(unhex(key), unhex(iv), ciphertext, { padding: false })), SP800_38A_PLAINTEXT);
  }
});

test('AES-CTR: SP 800-38A F.5', () => {
  const counter = 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff';
  const cases = [
    [
      KEY128,
      '874d6191b620e3261bef6864990db6ce9806f66b7970fdff8617187bb9fffdff5ae4df3edbd5d35e5b4f09020db03eab1e031dda2fbe03d1792170a0f3009cee',
    ],
    [
      KEY192,
      '1abc932417521ca24f2b0459fe7e6e0b090339ec0aa6faefd5ccc2c6f4ce8e941e36b26bd1ebc670d1bd1d665620abf74f78a7f6d29809585a97daec58c6b050',
    ],
    [
      KEY256,
      '601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c52b0930daa23de94ce87017ba2d84988ddfc9c58db67aada613c2dd08457941a6',
    ],
  ];
  for (const [key, expected] of cases) {
    assert.equal(hex(aes.ctr(unhex(key), unhex(counter), unhex(SP800_38A_PLAINTEXT))), expected, key);
    assert.equal(hex(aes.ctr(unhex(key), unhex(counter), unhex(expected))), SP800_38A_PLAINTEXT);
  }
});

test('AES-ECB, AES-CBC (PKCS#7) and AES-CTR match node:crypto for every length up to 70 bytes', () => {
  for (const keyLength of [16, 24, 32]) {
    const key = random(keyLength);
    const iv = random(16);
    const bits = keyLength * 8;
    for (let length = 0; length <= 70; length++) {
      const data = random(length);
      const ecb = createCipheriv(`aes-${bits}-ecb`, key, null);
      const ecbExpected = Buffer.concat([ecb.update(data), ecb.final()]);
      assert.equal(hex(aes.ecb.encrypt(key, data)), hex(ecbExpected), `ecb ${bits} ${length}`);
      assert.equal(hex(aes.ecb.decrypt(key, ecbExpected)), hex(data));
      const cbc = createCipheriv(`aes-${bits}-cbc`, key, iv);
      const cbcExpected = Buffer.concat([cbc.update(data), cbc.final()]);
      assert.equal(hex(aes.cbc.encrypt(key, iv, data)), hex(cbcExpected), `cbc ${bits} ${length}`);
      assert.equal(hex(aes.cbc.decrypt(key, iv, cbcExpected)), hex(data));
      const ctr = createCipheriv(`aes-${bits}-ctr`, key, iv);
      assert.equal(hex(aes.ctr(key, iv, data)), hex(Buffer.concat([ctr.update(data), ctr.final()])), `ctr ${length}`);
    }
  }
  // The CTR counter carries across all 128 bits.
  const key = random(16);
  const edge = unhex('00000000000000ffffffffffffffffff');
  const ctr = createCipheriv('aes-128-ctr', key, edge);
  const data = random(64);
  assert.equal(hex(aes.ctr(key, edge, data)), hex(Buffer.concat([ctr.update(data), ctr.final()])));
});

test('PKCS#7: a wrong pad is refused', () => {
  const key = random(16);
  const iv = random(16);
  const good = aes.cbc.encrypt(key, iv, new Uint8Array([1, 2, 3]));
  assert.equal(hex(aes.cbc.decrypt(key, iv, good)), '010203');
  const zeroPad = aes.cbc.encrypt(key, iv, new Uint8Array(16), { padding: false });
  assert.throws(() => aes.cbc.decrypt(key, iv, zeroPad), { code: 'bad_padding' });
  const bigPad = aes.ecb.encrypt(key, new Uint8Array(16).fill(17), { padding: false });
  assert.throws(() => aes.ecb.decrypt(key, bigPad), { code: 'bad_padding' });
  const mixed = new Uint8Array(16).fill(4);
  mixed[13] = 3;
  assert.throws(() => aes.ecb.decrypt(key, aes.ecb.encrypt(key, mixed, { padding: false })), { code: 'bad_padding' });
  assert.throws(() => aes.cbc.decrypt(key, iv, new Uint8Array(17)), { code: 'bad_length' });
});

// ---------------------------------------------------------------------- GCM

// [key, iv, plaintext, aad, ciphertext || tag]; the tag is what follows the
// plaintext length, so some of these use 12- to 15-byte tags.
const GCM_VECTORS = [
  ['00000000000000000000000000000000', '000000000000000000000000', '', '', '58e2fccefa7e3061367f1d57a4e7455a'],
  [
    '00000000000000000000000000000000',
    '000000000000000000000000',
    '00000000000000000000000000000000',
    '',
    '0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf',
  ],
  ['11754cd72aec309bf52f7687212e8957', '3c819d9a9bed087615030b65', '', '', '250327c674aaf477aef2675748cf6971'],
  ['e2e001a36c60d2bf40d69ff5b2b1161ea218db263be16a4e', '3c819d9a9bed087615030b65', '', '', 'c7b8da1fe2e3dccc4071ba92a0a57ba8'],
  ['5394e890d37ba55ec9d5f327f15680f6a63ef5279c79331643ad0af6d2623525', '3c819d9a9bed087615030b65', '', '', 'd9b260d4bc4630733ffb642f5ce45726'],
  ['fbe3467cc254f81be8e78d765a2e6333', 'c6697351ff4aec29cdbaabf2', '', '67', '3659cdc25288bf499ac736c03bfc1159'],
  ['8a7f9d80d08ad0bd5a20fb689c88f9fc', '88b7b27d800937fda4f47301', '', '50edd0503e0d7b8c91608eb5a1', 'ed6f65322a4740011f91d2aae22dd44e'],
  ['051758e95ed4abb2cdc69bb454110e82', 'c99a66320db73158a35a255d', '', '67c6697351ff4aec29cdbaabf2fbe3467cc254f81be8e78d765a2e63339f', '6ce77f1a5616c505b6aec09420234036'],
  ['7fddb57453c241d03efbed3ac44e371c', 'ee283a3fc75575e33efd4887', 'd5de42b461646c255c87bd2962d3b9a2', '', '2ccda4a5415cb91e135c2a0f78c9b2fdb36d1df9b9d5e596f83e8b7f52971cb3'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c', '54cc7dc2c37ec006bcc6d1da', '007c5e5b3e59df24a7c355584fc1518d', '', '7bd53594c28b6c6596feb240199cad4c9badb907fd65bde541b8df3bd444d3a8'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', '54cc7dc2c37ec006bcc6d1da', '007c5e5b3e59df24a7c355584fc1518d', '', 'd50b9e252b70945d4240d351677eb10f937cdaef6f2822b6a3191654ba41b197'],
  ['ab72c77b97cb5fe9a382d9fe81ffdbed', '54cc7dc2c37ec006bcc6d1da', '007c5e5b3e59df24a7c355584fc1518dabcdefab', '', '0e1bde206a07a9c2c1b65300f8c64997b73381a6ff6bc24c5146fbd73361f4fe'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', '54cc7dc2c37ec006bcc6d1da', '007c5e5b3e59df24a7c355584fc1518dabcdefab', '', 'd50b9e252b70945d4240d351677eb10f27fd385388ad3b72b96a2d5dea1240ae'],
  ['fe47fcce5fc32665d2ae399e4eec72ba', '5adb9609dbaeb58cbd6e7275', '7c0e88c88899a779228465074797cd4c2e1498d259b54390b85e3eef1c02df60e743f1b840382c4bccaf3bafb4ca8429bea063', '88319d6e1d3ffa5f987199166c8a9b56c2aeba5a', '98f4826f05a265e6dd2be82db241c0fbbbf9ffb1c173aa83964b7cf5393043736365253ddbc5db8778371495da76d269e5db3e291ef1982e4defedaa2249f898556b47'],
  ['2c1f21cf0f6fb3661943155c3e3d8492', '23cb5ff362e22426984d1907', '42f758836986954db44bf37c6ef5e4ac0adaf38f27252a1b82d02ea949c8a1a2dbc0d68b5615ba7c1220ff6510e259f06655d8', '5d3624879d35e46849953e45a32a624d6a6c536ed9857c613b572b0333e701557a713e3f010ecdf9a6bd6c9e3e44b065208645aff4aabee611b391528514170084ccf587177f4488f33cfb5e979e42b6e1cfc0a60238982a7aec', '81824f0e0d523db30d3da369fdc0d60894c7a0a20646dd015073ad2732bd989b14a222b6ad57af43e1895df9dca2a5344a62cc57a3ee28136e94c74838997ae9823f3a'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', 'e1934f5db57cc983e6b180e7', '73ed042327f70fe9c572a61545eda8b2a0c6e1d6c291ef19248e973aee6c312012f490c2c6f6166f4a59431e182663fcaea05a', '0a8a18a7150e940c3d87b38e73baee9a5c049ee21795663e264b694a949822b639092d0e67015e86363583fcf0ca645af9f43375f05fdb4ce84f411dcbca73c2220dea03a20115d2e51398344b16bee1ed7c499b353d6c597af8', 'fc1ae2b5dcd2c4176c3f538b4c3cc21197f79e608cc3730167936382e4b1e5a7b75ae1678bcebd876705477eb0e0fdbbcda92fb9a0dc58c8d8f84fb590e0422e6077ef'],
  ['d9f7d2411091f947b4d6f1e2d1f0fb2e', 'e1934f5db57cc983e6b180e7', '67c6697351ff4aec29cdbaabf2fbe3467cc254f81be8e78d765a2e63339fc99a66320db73158a35a255d051758e95ed4abb2cdc69bb454110e827441213ddc8770e93ea141e1fc673e017e97eadc6b968f385c2aecb03bfb32af3c54ec18db5c021afe43fbfaaa3afb29d1e6053c7c9475d8be6189f95cbba8990f95b1ebf1b3aabbccddee', '0a8a18a7150e940c3d87b38e73baee9a5c049ee21795663e264b694a949822b639092d0e67015e86363583fcf0ca645af9f43375f05fdb4ce84f411dcbca73c2220dea03a20115d2e51398344b16bee1ed7c499b353d6c597af8', 'be86d00ce4e150190f646eae0f670ad26b3af66db45d2ee3fd71badd2fe763396bdbca498f3f779c70b80ed2695943e15139b406e5147b3855a1441dfb7bd64954b581e3db0ddf26b1c759e2276a4c18a8e4ad4b890f473e61c78e60074bd0633961e87e66d0a1be77c51ab6b9bb3318ccdd43794ffc18a03a83c1d368eeea590a13407c7ef48efc66e26047f3ab9deed0412ce89e'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', 'e1934f5db57cc983e6b180e7', '67c6697351ff4aec29cdbaabf2fbe3467cc254f81be8e78d765a2e63339fc99a66320db73158a35a255d051758e95ed4abb2cdc69bb454110e827441213ddc8770e93ea141e1fc673e017e97eadc6b968f385c2aecb03bfb32af3c54ec18db5c021afe43fbfaaa3afb29d1e6053c7c9475d8be6189f95cbba8990f95b1ebf1b3aabbccddee', '0a8a18a7150e940c3d87b38e73baee9a5c049ee21795663e264b694a949822b639092d0e67015e86363583fcf0ca645af9f43375f05fdb4ce84f411dcbca73c2220dea03a20115d2e51398344b16bee1ed7c499b353d6c597af8', 'e8318fe5aada811280804f35fb2a89e54bf32b4e55ba7b953547dadb39421d1dc39c7c127c6008b208010177f02fc093c8bbb8b3834d0e060d96dda96ba386c7c01224a4cac1edebffda4f9a64692bfbffb9f7c2999069fab84205224978a10d815d5ab8fa31e4e11630ba01c3b6cb99bef5772357ce86b83b4fb45ea7146402d560b6ad07de635b9366865e788a6bcdb132dcd079'],
  ['fe9bb47deb3a61e423c2231841cfd1fb', '4d328eb776f500a2f7fb47aa', 'f1cc3818e421876bb6b8bbd6c9', '', 'b88c5c1977b35b517b0aeae96743fd4727fe5cdb4b5b42818dea7ef8c9'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', '12823ab601c350ea4bc2488c', '793cd125b0b84a043e3ac67717', '', 'e796c39074c7783a38193e3f8d46b355adacca7198d16d879fbfeac6e3'],
  ['1672c3537afa82004c6b8a46f6f0d026', '05', '', '', '8e2ad721f9455f74d8b53d3141f27e8e'],
  ['9a4fea86a621a91ab371e492457796c0', '75', 'ca6131faf0ff210e4e693d6c31c109fc5b6f54224eb120f37de31dc59ec669b6', '4f6e2585c161f05a9ae1f2f894e9f0ab52b45d0f', '5698c0a384241d30004290aac56bb3ece6fe8eacc5c4be98954deb9c3ff6aebf5d50e1af100509e1fba2a5e8a0af9670'],
  ['feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308', '75', 'ca6131faf0ff210e4e693d6c31c109fc5b6f54224eb120f37de31dc59ec669b6', '4f6e2585c161f05a9ae1f2f894e9f0ab52b45d0f', 'd73bebe722c5e312fe910ba71d5a6a063a4297203f819103dfa885a8076d095545a999affde3dbac2b5be6be39195ed0'],
  ['d0f1f4defa1e8c08b4b26d576392027c', '42b4f01eb9f5a1ea5b1eb73b0fb0baed54f387ecaa0393c7d7dffc6af50146ecc021abf7eb9038d4303d91f8d741a11743166c0860208bcc02c6258fd9511a2fa626f96d60b72fcff773af4e88e7a923506e4916ecbd814651e9f445adef4ad6a6b6c7290cc13b956130eef5b837c939fcac0cbbcc9656cd75b13823ee5acdac', '', '', '7ab49b57ddf5f62c427950111c5c4f0d'],
  ['4a0c00a3d284dea9d4bf8b8dde86685e', 'f8cbe82588e784bcacbe092cd9089b51e01527297f635bf294b3aa787d91057ef23869789698ac960707857f163ecb242135a228ad93964f5dc4a4d7f88fd7b3b07dd0a5b37f9768fb05a523639f108c34c661498a56879e501a2321c8a4a94d7e1b89db255ac1f685e185263368e99735ebe62a7f2931b47282be8eb165e4d7', '6d4bf87640a6a48a50d28797b7', '8d8c7ffc55086d539b5a8f0d1232654c', '0d803ec309482f35b8e6226f2b56303239298e06b281c2d51aaba3c125'],
  ['89c54b0d3bc3c397d5039058c220685f', 'bc7f45c00868758d62d4bb4d', '582670b0baf5540a3775b6615605bd05', '48d16cda0337105a50e2ed76fd18e114', 'fc2d4c4eee2209ddbba6663c02765e6955e783b00156f5da0446e2970b877f'],
  ['bad6049678bf75c9087b3e3ae7e72c13', 'a0a017b83a67d8f1b883e561', 'a1be93012f05a1958440f74a5311f4a1', 'f7c27b51d5367161dc2ff1e9e3edc6f2', '36f032f7e3dc3275ca22aedcdc68436b99a2227f8bb69d45ea5d8842cd08'],
  ['66a3c722ccf9709525650973ecc100a9', '1621d42d3a6d42a2d2bf9494', '61fa9dbbed2190fbc2ffabf5d2ea4ff8', 'd7a9b6523b8827068a6354a6d166c6b9', 'fef3b20f40e08a49637cc82f4c89b8603fd5c0132acfab97b5fff651c4'],
  ['562ae8aadb8d23e0f271a99a7d1bd4d1', 'f7a5e2399413b89b6ad31aff', 'bbdc3504d803682aa08a773cde5f231a', '2b9680b886b3efb7c6354b38c63b5373', 'e2b7e5ed5ff27fc8664148f5a628a46dcbf2015184fffb82f2651c36'],
];

test('AES-GCM: the McGrew-Viega test cases 1-2 and NIST CAVP vectors', () => {
  for (const [index, [key, iv, plaintext, aad, sealed]] of GCM_VECTORS.entries()) {
    const tagLength = (sealed.length - plaintext.length) / 2;
    const out = aes.gcm.encrypt(unhex(key), unhex(iv), unhex(plaintext), unhex(aad), tagLength);
    assert.equal(hex(out), sealed, `vector ${index}`);
    const opened = aes.gcm.decrypt(unhex(key), unhex(iv), unhex(sealed), unhex(aad), tagLength);
    assert.equal(opened && hex(opened), plaintext, `vector ${index} decrypts`);
    assert.equal(aes.gcm.decrypt(unhex(key), unhex(iv), flip(unhex(sealed), 0), unhex(aad), tagLength), null);
  }
});

test('AES-GCM matches node:crypto for IVs of 1, 8, 12, 16 and 60 bytes', () => {
  for (const keyLength of [16, 24, 32]) {
    for (const ivLength of [1, 8, 12, 16, 60]) {
      for (const length of [0, 1, 15, 16, 17, 100]) {
        const key = random(keyLength);
        const iv = random(ivLength);
        const aad = random(length % 23);
        const data = random(length);
        const cipher = createCipheriv(`aes-${keyLength * 8}-gcm`, key, iv);
        cipher.setAAD(aad);
        const expected = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
        const sealed = aes.gcm.encrypt(key, iv, data, aad);
        assert.equal(hex(sealed), hex(expected), `gcm ${keyLength} iv ${ivLength} len ${length}`);
        assert.equal(hex(aes.gcm.decrypt(key, iv, sealed, aad)), hex(data));
        assert.equal(aes.gcm.decrypt(key, iv, sealed, flip(aad.length ? aad : new Uint8Array(1), 0)), null);
        assert.equal(aes.gcm.decrypt(key, iv, flip(sealed, sealed.length - 1), aad), null);
      }
    }
  }
  assert.equal(aes.gcm.decrypt(random(16), random(12), new Uint8Array(15)), null);
  assert.throws(() => aes.gcm.encrypt(random(16), new Uint8Array(0), new Uint8Array(1)), { code: 'bad_length' });
});

// ---------------------------------------------------------------------- CCM

// [key, nonce, header length, packet in, packet out]: RFC 3610 packet vectors
// 1-6 (8-byte tags) and 13-18 (8-byte tags, other key). The header is the AAD.
const CCM_VECTORS = [
  ['c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', '00000003020100a0a1a2a3a4a5', 8, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e', '0001020304050607588c979a61c663d2f066d0c2c0f989806d5f6b61dac38417e8d12cfdf926e0'],
  ['c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', '00000004030201a0a1a2a3a4a5', 8, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', '000102030405060772c91a36e135f8cf291ca894085c87e3cc15c439c9e43a3ba091d56e10400916'],
  ['c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', '00000005040302a0a1a2a3a4a5', 8, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', '000102030405060751b1e5f44a197d1da46b0f8e2d282ae871e838bb64da8596574adaa76fbd9fb0c5'],
  ['c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', '00000006050403a0a1a2a3a4a5', 12, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e', '000102030405060708090a0ba28c6865939a9a79faaa5c4c2a9d4a91cdac8c96c861b9c9e61ef1'],
  ['c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', '00000007060504a0a1a2a3a4a5', 12, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', '000102030405060708090a0bdcf1fb7b5d9e23fb9d4e131253658ad86ebdca3e51e83f077d9c2d93'],
  ['c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', '00000008070605a0a1a2a3a4a5', 12, '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', '000102030405060708090a0b6fc1b011f006568b5171a42d953d469b2570a4bd87405a0443ac91cb94'],
  ['d7828d13b2b0bdc325a76236df93cc6b', '00412b4ea9cdbe3c9696766cfa', 8, '0be1a88bace018b108e8cf97d820ea258460e96ad9cf5289054d895ceac47c', '0be1a88bace018b14cb97f86a2a4689a877947ab8091ef5386a6ffbdd080f8e78cf7cb0cddd7b3'],
  ['d7828d13b2b0bdc325a76236df93cc6b', '0033568ef7b2633c9696766cfa', 8, '63018f76dc8a1bcb9020ea6f91bdd85afa0039ba4baff9bfb79c7028949cd0ec', '63018f76dc8a1bcb4ccb1e7ca981befaa0726c55d378061298c85c92814abc33c52ee81d7d77c08a'],
  ['d7828d13b2b0bdc325a76236df93cc6b', '00103fe41336713c9696766cfa', 8, 'aa6cfa36cae86b40b916e0eacc1c00d7dcec68ec0b3bbb1a02de8a2d1aa346132e', 'aa6cfa36cae86b40b1d23a2220ddc0ac900d9aa03c61fcf4a559a4417767089708a776796edb723506'],
  ['d7828d13b2b0bdc325a76236df93cc6b', '00764c63b8058e3c9696766cfa', 12, 'd0d0735c531e1becf049c24412daac5630efa5396f770ce1a66b21f7b2101c', 'd0d0735c531e1becf049c24414d253c3967b70609b7cbb7c499160283245269a6f49975bcadeaf'],
  ['d7828d13b2b0bdc325a76236df93cc6b', '00f8b678094e3b3c9696766cfa', 12, '77b60f011c03e1525899bcaee88b6a46c78d63e52eb8c546efb5de6f75e9cc0d', '77b60f011c03e1525899bcae5545ff1a085ee2efbf52b2e04bee1e2336c73e3f762c0c7744fe7e3c'],
  ['d7828d13b2b0bdc325a76236df93cc6b', '00d560912d3f703c9696766cfa', 12, 'cd9044d2b71fdb8120ea60c06435acbafb11a82e2f071d7ca4a5ebd93a803ba87f', 'cd9044d2b71fdb8120ea60c0009769ecabdf48625594c59251e6035722675e04c847099e5ae0704551'],
];

test('AES-CCM: RFC 3610 packet vectors', () => {
  for (const [index, [key, nonce, headerLength, input, output]] of CCM_VECTORS.entries()) {
    const packet = unhex(input);
    const expected = unhex(output);
    const aad = packet.subarray(0, headerLength);
    const plaintext = packet.subarray(headerLength);
    const tagLength = expected.length - packet.length;
    const sealed = aes.ccm.encrypt(unhex(key), unhex(nonce), plaintext, aad, tagLength);
    assert.equal(hex(sealed), hex(expected.subarray(headerLength)), `vector ${index}`);
    const opened = aes.ccm.decrypt(unhex(key), unhex(nonce), sealed, aad, tagLength);
    assert.equal(opened && hex(opened), hex(plaintext));
    assert.equal(aes.ccm.decrypt(unhex(key), unhex(nonce), flip(sealed, 3), aad, tagLength), null);
  }
});

test('AES-CCM: SP 800-38C example 1', () => {
  const sealed = aes.ccm.encrypt(
    unhex('404142434445464748494a4b4c4d4e4f'),
    unhex('10111213141516'),
    unhex('20212223'),
    unhex('0001020304050607'),
    4,
  );
  assert.equal(hex(sealed), '7162015b4dac255d');
});

test('AES-CCM matches node:crypto for nonces of 7 to 13 bytes and every tag length', () => {
  for (const nonceLength of [7, 8, 11, 12, 13]) {
    for (const tagLength of [4, 6, 8, 10, 12, 14, 16]) {
      for (const length of [0, 1, 16, 33]) {
        const key = random(16);
        const nonce = random(nonceLength);
        const aad = random((length * 7) % 30);
        const data = random(length);
        const cipher = createCipheriv('aes-128-ccm', key, nonce, { authTagLength: tagLength });
        cipher.setAAD(aad, { plaintextLength: data.length });
        const expected = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
        const sealed = aes.ccm.encrypt(key, nonce, data, aad, tagLength);
        assert.equal(hex(sealed), hex(expected), `ccm nonce ${nonceLength} tag ${tagLength} len ${length}`);
        assert.equal(hex(aes.ccm.decrypt(key, nonce, sealed, aad, tagLength)), hex(data));
      }
    }
  }
  assert.throws(() => aes.ccm.encrypt(random(16), random(6), new Uint8Array(1)), { code: 'bad_length' });
  assert.throws(() => aes.ccm.encrypt(random(16), random(12), new Uint8Array(1), null, 5), { code: 'bad_length' });
});

// ----------------------------------------------------------------- ChaCha20

const SUNSCREEN = Buffer.from(
  "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
);
const IETF =
  '416e79207375626d697373696f6e20746f20746865204945544620696e74656e6465642062792074686520436f6e7472696275746f7220666f72207075626c69636174696f6e20617320616c6c206f722070617274206f6620616e204945544620496e7465726e65742d4472616674206f722052464320616e6420616e792073746174656d656e74206d6164652077697468696e2074686520636f6e74657874206f6620616e204945544620616374697669747920697320636f6e7369646572656420616e20224945544620436f6e747269627574696f6e222e20537563682073746174656d656e747320696e636c756465206f72616c2073746174656d656e747320696e20494554462073657373696f6e732c2061732077656c6c206173207772697474656e20616e6420656c656374726f6e696320636f6d6d756e69636174696f6e73206d61646520617420616e792074696d65206f7220706c6163652c207768696368206172652061646472657373656420746f';
const JABBERWOCKY =
  '2754776173206272696c6c69672c20616e642074686520736c6974687920746f7665730a446964206779726520616e642067696d626c6520696e2074686520776162653a0a416c6c206d696d737920776572652074686520626f726f676f7665732c0a416e6420746865206d6f6d65207261746873206f757467726162652e';
const KEY_0_31 = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

test('ChaCha20: the block function, RFC 8439 2.3.2 and A.1', () => {
  assert.equal(
    hex(lib.chacha20(unhex(KEY_0_31), unhex('000000090000004a00000000'), new Uint8Array(64), 1)),
    '10f1e7e4d13b5915500fdd1fa32071c4c7d1f4c733c068030422aa9ac3d46c4ed2826446079faa0914c2d705d98b02a2b5129cd1de164eb9cbd083e8a2503c4e',
  );
  const zero = '0'.repeat(64);
  const cases = [
    [zero, '000000000000000000000000', 0, '76b8e0ada0f13d90405d6ae55386bd28bdd219b8a08ded1aa836efcc8b770dc7da41597c5157488d7724e03fb8d84a376a43b8f41518a11cc387b669b2ee6586'],
    [zero, '000000000000000000000000', 1, '9f07e7be5551387a98ba977c732d080dcb0f29a048e3656912c6533e32ee7aed29b721769ce64e43d57133b074d839d531ed1f28510afb45ace10a1f4b794d6f'],
    ['0'.repeat(63) + '1', '000000000000000000000000', 1, '3aeb5224ecf849929b9d828db1ced4dd832025e8018b8160b82284f3c949aa5a8eca00bbb4a73bdad192b5c42f73f2fd4e273644c8b36125a64addeb006c13a0'],
    ['00ff' + '0'.repeat(60), '000000000000000000000000', 2, '72d54dfbf12ec44b362692df94137f328fea8da73990265ec1bbbea1ae9af0ca13b25aa26cb4a648cb9b9d1be65b2c0924a66c54d545ec1b7374f4872e99f096'],
    [zero, '000000000000000000000002', 0, 'c2c64d378cd536374ae204b9ef933fcd1a8b2288b3dfa49672ab765b54ee27c78a970e0e955c14f3a88e741b97c286f75f8fc299e8148362fa198a39531bed6d'],
  ];
  for (const [key, nonce, counter, block] of cases) {
    assert.equal(hex(lib.chacha20(unhex(key), unhex(nonce), new Uint8Array(64), counter)), block);
  }
});

test('ChaCha20: encryption, RFC 8439 2.4.2 and A.2', () => {
  assert.equal(
    hex(lib.chacha20(unhex(KEY_0_31), unhex('000000000000004a00000000'), SUNSCREEN, 1)),
    '6e2e359a2568f98041ba0728dd0d6981e97e7aec1d4360c20a27afccfd9fae0bf91b65c5524733ab8f593dabcd62b3571639d624e65152ab8f530c359f0861d807ca0dbf500d6a6156a38e088a22b65e52bc514d16ccf806818ce91ab77937365af90bbf74a35be6b40b8eedf2785e42874d',
  );
  assert.equal(
    hex(lib.chacha20(unhex('0'.repeat(63) + '1'), unhex('000000000000000000000002'), unhex(IETF), 1)),
    'a3fbf07df3fa2fde4f376ca23e82737041605d9f4f4f57bd8cff2c1d4b7955ec2a97948bd3722915c8f3d337f7d370050e9e96d647b7c39f56e031ca5eb6250d4042e02785ececfa4b4bb5e8ead0440e20b6e8db09d881a7c6132f420e52795042bdfa7773d8a9051447b3291ce1411c680465552aa6c405b7764d5e87bea85ad00f8449ed8f72d0d662ab052691ca66424bc86d2df80ea41f43abf937d3259dc4b2d0dfb48a6c9139ddd7f76966e928e635553ba76c5c879d7b35d49eb2e62b0871cdac638939e25e8a1e0ef9d5280fa8ca328b351c3c765989cbcf3daa8b6ccc3aaf9f3979c92b3720fc88dc95ed84a1be059c6499b9fda236e7e818b04b0bc39c1e876b193bfe5569753f88128cc08aaa9b63d1a16f80ef2554d7189c411f5869ca52c5b83fa36ff216b9c1d30062bebcfd2dc5bce0911934fda79a86f6e698ced759c3ff9b6477338f3da4f9cd8514ea9982ccafb341b2384dd902f3d1ab7ac61dd29c6f21ba5b862f3730e37cfdc4fd806c22f221',
  );
  assert.equal(
    hex(
      lib.chacha20(
        unhex('1c9240a5eb55d38af333888604f6b5f0473917c1402b80099dca5cbc207075c0'),
        unhex('000000000000000000000002'),
        unhex(JABBERWOCKY),
        42,
      ),
    ),
    '62e6347f95ed87a45ffae7426f27a1df5fb69110044c0d73118effa95b01e5cf166d3df2d721caf9b21e5fb14c616871fd84c54f9d65b283196c7fe4f60553ebf39c6402c42234e32a356b3e764312a61a5532055716ead6962568f87d3f3f7704c6a8d1bcd1bf4d50d6154b6da731b187b58dfd728afa36757a797ac188d1',
  );
});

test('ChaCha20 matches node:crypto; an 8-byte nonce means four zero bytes in front', () => {
  for (const length of [0, 1, 63, 64, 65, 300]) {
    const key = random(32);
    const nonce = random(12);
    const data = random(length);
    for (const counter of [0, 1, 7]) {
      const iv = Buffer.concat([Buffer.from(Uint32Array.of(counter).buffer), nonce]);
      const cipher = createCipheriv('chacha20', key, iv);
      assert.equal(hex(lib.chacha20(key, nonce, data, counter)), hex(Buffer.concat([cipher.update(data), cipher.final()])));
    }
    const short = random(8);
    const padded = new Uint8Array(12);
    padded.set(short, 4);
    assert.equal(hex(lib.chacha20(key, short, data)), hex(lib.chacha20(key, padded, data)));
  }
  assert.throws(() => lib.chacha20(random(32), random(11), new Uint8Array(1)), { code: 'bad_length' });
  assert.throws(() => lib.chacha20(random(31), random(12), new Uint8Array(1)), { code: 'bad_length' });
  assert.throws(() => lib.chacha20(random(32), random(12), new Uint8Array(128), 0xffffffff), { code: 'bad_length' });
});

test('Poly1305: RFC 8439 2.5.2 and A.3, including the reduction corner cases', () => {
  assert.equal(
    hex(lib.poly1305(unhex('85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b'), Buffer.from('Cryptographic Forum Research Group'))),
    'a8061dc1305136c6c22b8baf0c0127a9',
  );
  const zero16 = '0'.repeat(32);
  const cases = [
    ['0'.repeat(64), '0'.repeat(128), zero16],
    [zero16 + '36e5f6b5c5e06070f0efca96227a863e', IETF, '36e5f6b5c5e06070f0efca96227a863e'],
    ['36e5f6b5c5e06070f0efca96227a863e' + zero16, IETF, 'f3477e7cd95417af89a6b8794c310cf0'],
    ['1c9240a5eb55d38af333888604f6b5f0473917c1402b80099dca5cbc207075c0', JABBERWOCKY, '4541669a7eaaee61e708dc7cbcc5eb62'],
    ['02' + '0'.repeat(30) + zero16, 'ff'.repeat(16), '03' + '0'.repeat(30)],
    ['02' + '0'.repeat(30) + 'ff'.repeat(16), '02' + '0'.repeat(30), '03' + '0'.repeat(30)],
    [
      '01' + '0'.repeat(30) + zero16,
      'ff'.repeat(16) + 'f0' + 'ff'.repeat(15) + '11' + '00'.repeat(15),
      '05' + '0'.repeat(30),
    ],
    [
      '01' + '0'.repeat(30) + zero16,
      'ff'.repeat(16) + 'fb' + 'fe'.repeat(15) + '01'.repeat(16),
      zero16,
    ],
    ['02' + '0'.repeat(30) + zero16, 'fd' + 'ff'.repeat(15), 'fa' + 'ff'.repeat(15)],
    [
      '0100000000000000' + '0400000000000000' + zero16,
      'e33594d7505e43b90000000000000000' + '3394d7505e4379cd0100000000000000' + zero16 + '01' + '0'.repeat(30),
      '14000000000000005500000000000000',
    ],
    [
      '0100000000000000' + '0400000000000000' + zero16,
      'e33594d7505e43b90000000000000000' + '3394d7505e4379cd0100000000000000' + zero16,
      '13000000000000000000000000000000',
    ],
  ];
  for (const [index, [key, message, tag]] of cases.entries()) {
    assert.equal(hex(lib.poly1305(unhex(key), unhex(message))), tag, `A.3 vector ${index + 1}`);
  }
});

test('ChaCha20-Poly1305: RFC 8439 2.8.2 and A.5', () => {
  const key = unhex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
  const nonce = unhex('070000004041424344454647');
  const aad = unhex('50515253c0c1c2c3c4c5c6c7');
  const sealed = lib.chacha20poly1305.encrypt(key, nonce, SUNSCREEN, aad);
  assert.equal(
    hex(sealed),
    'd31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b6116' +
      '1ae10b594f09e26a7e902ecbd0600691',
  );
  assert.equal(Buffer.from(lib.chacha20poly1305.decrypt(key, nonce, sealed, aad)).toString(), SUNSCREEN.toString());
  assert.equal(lib.chacha20poly1305.decrypt(key, nonce, flip(sealed, 5), aad), null);
  assert.equal(lib.chacha20poly1305.decrypt(key, nonce, sealed, flip(aad, 0)), null);

  const opened = lib.chacha20poly1305.decrypt(
    unhex('1c9240a5eb55d38af333888604f6b5f0473917c1402b80099dca5cbc207075c0'),
    unhex('000000000102030405060708'),
    unhex(
      '64a0861575861af460f062c79be643bd5e805cfd345cf389f108670ac76c8cb24c6cfc18755d43eea09ee94e382d26b0bdb7b73c321b0100d4f03b7f355894cf332f830e710b97ce98c8a84abd0b948114ad176e008d33bd60f982b1ff37c8559797a06ef4f0ef61c186324e2b3506383606907b6a7c02b0f9f6157b53c867e4b9166c767b804d46a59b5216cde7a4e99040c5a40433225ee282a1b0a06c523eaf4534d7f83fa1155b0047718cbc546a0d072b04b3564eea1b422273f548271a0bb2316053fa76991955ebd63159434ecebb4e466dae5a1073a6727627097a1049e617d91d361094fa68f0ff77987130305beaba2eda04df997b714d6c6f2c29a6ad5cb4022b02709b' +
        'eead9d67890cbb22392336fea1851f38',
    ),
    unhex('f33388860000000000004e91'),
  );
  assert.equal(
    opened && hex(opened),
    '496e7465726e65742d4472616674732061726520647261667420646f63756d656e74732076616c696420666f722061206d6178696d756d206f6620736978206d6f6e74687320616e64206d617920626520757064617465642c207265706c616365642c206f72206f62736f6c65746564206279206f7468657220646f63756d656e747320617420616e792074696d652e20497420697320696e617070726f70726961746520746f2075736520496e7465726e65742d447261667473206173207265666572656e6365206d6174657269616c206f7220746f2063697465207468656d206f74686572207468616e206173202fe2809c776f726b20696e2070726f67726573732e2fe2809d',
  );
});

test('ChaCha20-Poly1305 matches node:crypto, with the HomeKit nonce layout', () => {
  for (const length of [0, 1, 15, 16, 17, 64, 1024]) {
    const key = random(32);
    const nonce = Buffer.concat([Buffer.alloc(4), Buffer.from('PS-Msg05')]);
    const aad = random(length % 13);
    const data = random(length);
    const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    cipher.setAAD(aad, { plaintextLength: data.length });
    const expected = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
    assert.equal(hex(lib.chacha20poly1305.encrypt(key, nonce, data, aad)), hex(expected), `length ${length}`);
    assert.equal(hex(lib.chacha20poly1305.encrypt(key, Buffer.from('PS-Msg05'), data, aad)), hex(expected));
    const decipher = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    decipher.setAAD(aad, { plaintextLength: data.length });
    decipher.setAuthTag(expected.subarray(expected.length - 16));
    decipher.update(expected.subarray(0, expected.length - 16));
    decipher.final();
    assert.equal(hex(lib.chacha20poly1305.decrypt(key, nonce, expected, aad)), hex(data));
  }
  assert.equal(lib.chacha20poly1305.decrypt(random(32), random(12), new Uint8Array(15)), null);
});
