// Modular arithmetic on unsigned big-endian byte strings, as SRP needs it.
//
// When the runtime has the BigInt() function (QuickJS, JavaScriptCore, V8)
// the numbers are native BigInts, created only through BigInt() calls. When
// it does not, they are 26-bit limbs in Float64Arrays multiplied with
// Montgomery's method; every intermediate value stays below 2^53, so the
// doubles are exact. Both engines expose the same interface.

'use strict';

var util = require('./util.js');

var CryptoError = util.CryptoError;

var NativeBigInt = (function () {
  if (typeof BigInt !== 'function') return null;
  try {
    var big = BigInt;
    if ((big(3) * big(5) % big(7)).toString() !== '1') return null;
    if (big('0xff').toString(16) !== 'ff') return null;
    return big;
  } catch (error) {
    return null;
  }
})();

function stripZeros(bytes) {
  var i = 0;
  while (i < bytes.length && bytes[i] === 0) i++;
  return bytes.subarray(i);
}

/** base^exponent, left to right with 4-bit windows (one per hex digit of the exponent). */
function windowedPow(ctx, base, exponent) {
  var digits = util.toHex(stripZeros(util.toBytes(exponent)));
  if (digits.length === 0) return ctx.one();
  var table = [ctx.one(), base];
  var i;
  for (i = 2; i < 16; i++) table[i] = ctx.mul(table[i - 1], base);
  var result = table[parseInt(digits.charAt(0), 16)];
  for (i = 1; i < digits.length; i++) {
    result = ctx.mul(result, result);
    result = ctx.mul(result, result);
    result = ctx.mul(result, result);
    result = ctx.mul(result, result);
    var digit = parseInt(digits.charAt(i), 16);
    if (digit !== 0) result = ctx.mul(result, table[digit]);
  }
  return result;
}

// ----------------------------------------------------------- native BigInt

function nativeFromBytes(bytes) {
  return bytes.length === 0 ? NativeBigInt(0) : NativeBigInt('0x' + util.toHex(bytes));
}

function NativeModulus(modulus) {
  this.engine = 'bigint';
  this.byteLength = modulus.length;
  this.n = nativeFromBytes(modulus);
  this.zero = NativeBigInt(0);
}

NativeModulus.prototype.fromBytes = function (bytes) {
  return nativeFromBytes(util.toBytes(bytes)) % this.n;
};

NativeModulus.prototype.toBytes = function (x) {
  var text = x.toString(16);
  if (text.length % 2 !== 0) text = '0' + text;
  return util.padLeft(util.fromHex(text), this.byteLength);
};

NativeModulus.prototype.one = function () {
  return NativeBigInt(1) % this.n;
};

NativeModulus.prototype.mul = function (a, b) {
  return (a * b) % this.n;
};

NativeModulus.prototype.sub = function (a, b) {
  var d = (a - b) % this.n;
  return d < this.zero ? d + this.n : d;
};

NativeModulus.prototype.isZero = function (a) {
  return a === this.zero;
};

NativeModulus.prototype.pow = function (base, exponent) {
  return windowedPow(this, base, exponent);
};

// ------------------------------------------------- limbs and Montgomery

var BITS = 26;
var BASE = 67108864;

function limbsFromBytes(bytes, count) {
  var out = new Float64Array(count);
  var acc = 0;
  var accBits = 0;
  var k = 0;
  for (var i = bytes.length - 1; i >= 0; i--) {
    acc += bytes[i] * Math.pow(2, accBits);
    accBits += 8;
    if (accBits >= BITS) {
      if (k >= count) throw CryptoError('bad_input', 'the number is too large');
      var low = acc % BASE;
      out[k++] = low;
      acc = (acc - low) / BASE;
      accBits -= BITS;
    }
  }
  if (acc !== 0) {
    if (k >= count) throw CryptoError('bad_input', 'the number is too large');
    out[k] = acc;
  }
  return out;
}

function limbsToBytes(limbs, byteLength) {
  var out = new Uint8Array(byteLength);
  var acc = 0;
  var accBits = 0;
  var k = byteLength - 1;
  for (var i = 0; i < limbs.length; i++) {
    acc += limbs[i] * Math.pow(2, accBits);
    accBits += BITS;
    while (accBits >= 8) {
      var low = acc % 256;
      if (k >= 0) out[k--] = low;
      acc = (acc - low) / 256;
      accBits -= 8;
    }
  }
  if (k >= 0) out[k] = acc;
  return out;
}

function compare(a, b, size) {
  for (var i = size - 1; i >= 0; i--) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

/** a -= b over size limbs; returns the final borrow. */
function subtractInPlace(a, b, size) {
  var borrow = 0;
  for (var i = 0; i < size; i++) {
    var v = a[i] - b[i] - borrow;
    if (v < 0) {
      v += BASE;
      borrow = 1;
    } else {
      borrow = 0;
    }
    a[i] = v;
  }
  return borrow;
}

/** a += b over size limbs; returns the final carry. */
function addInPlace(a, b, size) {
  var carry = 0;
  for (var i = 0; i < size; i++) {
    var v = a[i] + b[i] + carry;
    if (v >= BASE) {
      v -= BASE;
      carry = 1;
    } else {
      carry = 0;
    }
    a[i] = v;
  }
  return carry;
}

function mulLow(a, b) {
  var p = a * b;
  return p - Math.floor(p / BASE) * BASE;
}

function MontgomeryModulus(modulus) {
  if ((modulus[modulus.length - 1] & 1) === 0) {
    throw CryptoError('bad_input', 'the modulus must be odd');
  }
  var size = Math.ceil((modulus.length * 8) / BITS);
  var i;
  this.engine = 'limbs';
  this.byteLength = modulus.length;
  this.size = size;
  this.n = limbsFromBytes(modulus, size);
  // nPrime = -n^-1 mod 2^26 by Newton's iteration (each step doubles the correct bits).
  var n0 = this.n[0];
  var inverse = 1;
  for (i = 0; i < 5; i++) inverse = mulLow(inverse, (2 - mulLow(n0, inverse) + BASE) % BASE);
  this.nPrime = (BASE - inverse) % BASE;
  this.scratch = new Float64Array(size + 2);
  this.plainOne = new Float64Array(size);
  this.plainOne[0] = 1;
  // R mod n and R^2 mod n, R = 2^(26 * size), by doubling.
  var x = new Float64Array(size);
  x[0] = 1;
  for (i = 0; i < BITS * size; i++) this.double(x);
  this.rModN = new Float64Array(x);
  for (i = 0; i < BITS * size; i++) this.double(x);
  this.r2 = x;
}

/** x = 2x mod n, for x < n. */
MontgomeryModulus.prototype.double = function (x) {
  var size = this.size;
  var carry = 0;
  for (var i = 0; i < size; i++) {
    var v = x[i] * 2 + carry;
    carry = v >= BASE ? 1 : 0;
    x[i] = v - carry * BASE;
  }
  if (carry || compare(x, this.n, size) >= 0) subtractInPlace(x, this.n, size);
};

/** a * b / R mod n for a, b < n (CIOS). */
MontgomeryModulus.prototype.mul = function (a, b) {
  var n = this.n;
  var size = this.size;
  var np = this.nPrime;
  var t = this.scratch;
  var i;
  var j;
  var c;
  var v;
  for (j = 0; j < size + 2; j++) t[j] = 0;
  for (i = 0; i < size; i++) {
    var ai = a[i];
    c = 0;
    for (j = 0; j < size; j++) {
      v = t[j] + ai * b[j] + c;
      c = Math.floor(v / BASE);
      t[j] = v - c * BASE;
    }
    v = t[size] + c;
    c = Math.floor(v / BASE);
    t[size] = v - c * BASE;
    t[size + 1] += c;
    var m = mulLow(t[0], np);
    v = t[0] + m * n[0];
    c = Math.floor(v / BASE);
    for (j = 1; j < size; j++) {
      v = t[j] + m * n[j] + c;
      c = Math.floor(v / BASE);
      t[j - 1] = v - c * BASE;
    }
    v = t[size] + c;
    c = Math.floor(v / BASE);
    t[size - 1] = v - c * BASE;
    t[size] = t[size + 1] + c;
    t[size + 1] = 0;
  }
  var out = new Float64Array(size);
  for (j = 0; j < size; j++) out[j] = t[j];
  if (t[size] !== 0 || compare(out, n, size) >= 0) subtractInPlace(out, n, size);
  return out;
};

/** Takes at most byteLength significant bytes; returns the number in Montgomery form. */
MontgomeryModulus.prototype.fromBytes = function (bytes) {
  bytes = stripZeros(util.toBytes(bytes));
  if (bytes.length > this.byteLength) throw CryptoError('bad_input', 'the number is longer than the modulus');
  var x = limbsFromBytes(bytes, this.size);
  while (compare(x, this.n, this.size) >= 0) subtractInPlace(x, this.n, this.size);
  return this.mul(x, this.r2);
};

MontgomeryModulus.prototype.toBytes = function (x) {
  return limbsToBytes(this.mul(x, this.plainOne), this.byteLength);
};

MontgomeryModulus.prototype.one = function () {
  return new Float64Array(this.rModN);
};

MontgomeryModulus.prototype.sub = function (a, b) {
  var out = new Float64Array(a);
  if (subtractInPlace(out, b, this.size)) addInPlace(out, this.n, this.size);
  return out;
};

MontgomeryModulus.prototype.isZero = function (a) {
  for (var i = 0; i < this.size; i++) if (a[i] !== 0) return false;
  return true;
};

MontgomeryModulus.prototype.pow = function (base, exponent) {
  return windowedPow(this, base, exponent);
};

// ------------------------------------------------------------ the module

/**
 * Returns the arithmetic modulo the given big-endian modulus. engine is
 * 'bigint', 'limbs' or undefined (BigInt when the runtime has it).
 */
function modulus(modulusBytes, engine) {
  var n = stripZeros(util.toBytes(modulusBytes, 'the modulus'));
  if (n.length === 0 || (n.length === 1 && n[0] === 1)) throw CryptoError('bad_input', 'the modulus must be above 1');
  if (engine === 'bigint' || (engine === undefined && NativeBigInt)) {
    if (!NativeBigInt) throw CryptoError('unsupported', 'the runtime has no BigInt');
    return new NativeModulus(n);
  }
  if (engine !== undefined && engine !== 'limbs') throw CryptoError('bad_input', 'unknown engine ' + engine);
  return new MontgomeryModulus(n);
}

/** The product of two unsigned big-endian byte strings. */
function multiply(a, b) {
  a = util.toBytes(a);
  b = util.toBytes(b);
  var acc = new Float64Array(a.length + b.length);
  var i;
  var j;
  for (i = 0; i < a.length; i++) {
    var ai = a[a.length - 1 - i];
    if (ai === 0) continue;
    for (j = 0; j < b.length; j++) acc[i + j] += ai * b[b.length - 1 - j];
  }
  var out = new Uint8Array(acc.length);
  var carry = 0;
  for (i = 0; i < acc.length; i++) {
    var v = acc[i] + carry;
    var low = v % 256;
    out[out.length - 1 - i] = low;
    carry = (v - low) / 256;
  }
  return out;
}

/** The sum of two unsigned big-endian byte strings. */
function add(a, b) {
  a = util.toBytes(a);
  b = util.toBytes(b);
  var length = Math.max(a.length, b.length) + 1;
  var out = new Uint8Array(length);
  var carry = 0;
  for (var i = 0; i < length; i++) {
    var v = (i < a.length ? a[a.length - 1 - i] : 0) + (i < b.length ? b[b.length - 1 - i] : 0) + carry;
    out[length - 1 - i] = v & 255;
    carry = v >> 8;
  }
  return out;
}

module.exports = {
  hasBigInt: NativeBigInt !== null,
  modulus: modulus,
  multiply: multiply,
  add: add,
};
