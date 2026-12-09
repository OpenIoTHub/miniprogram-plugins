// The part of Home Assistant's templates (Jinja2) that MQTT discovery
// payloads use: `{{ value_json.temperature }}`, `{{ value_json['a'].b }}`,
// `{{ value | int }}`, dict lookups such as `{{ {'off': 0}[value_json.mode] }}`,
// comparisons, `a if b else c`, `{% set x = … %}` and `{% if %}…{% endif %}`.
// Anything else (loops, macros, HA's own functions such as states()) makes
// compile() report the template as unsupported. Rendering follows Jinja's
// output: None as "None", booleans as "True"/"False", an undefined value as "".

'use strict';

function TemplateError(message) {
  var error = new Error(message);
  error.name = 'OihError';
  error.code = 'template';
  return error;
}

var UNDEFINED = undefined;

/** A dict literal: Python equality for keys (1 and 1.0 are one key, None is a key). */
function Dict(entries) {
  this.entries = entries;
}

Dict.prototype.lookup = function (key) {
  for (var i = 0; i < this.entries.length; i++) {
    if (equal(this.entries[i][0], key)) return this.entries[i][1];
  }
  return UNDEFINED;
};

Dict.prototype.has = function (key) {
  for (var i = 0; i < this.entries.length; i++) {
    if (equal(this.entries[i][0], key)) return true;
  }
  return false;
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Dict);
}

function equal(a, b) {
  if (a === UNDEFINED || b === UNDEFINED) return a === b;
  if (a === null || b === null) return a === b;
  if (typeof a === 'boolean' && typeof b === 'number') return (a ? 1 : 0) === b;
  if (typeof b === 'boolean' && typeof a === 'number') return (b ? 1 : 0) === a;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (error) {
      return false;
    }
  }
  return a === b;
}

function truthy(value) {
  if (value === UNDEFINED || value === null || value === false || value === 0 || value === '') return false;
  if (typeof value === 'number' && isNaN(value)) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Dict) return value.entries.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return true;
}

function quote(text) {
  return "'" + String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

/** Python's repr of a value inside a list or dict. */
function repr(value) {
  if (typeof value === 'string') return quote(value);
  return text(value);
}

/** What Jinja writes for a value. */
function text(value) {
  if (value === UNDEFINED) return '';
  if (value === null) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'number') {
    if (isNaN(value)) return 'nan';
    if (value === Infinity) return 'inf';
    if (value === -Infinity) return '-inf';
    return String(value);
  }
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return '[' + value.map(repr).join(', ') + ']';
  if (value instanceof Dict) {
    return '{' + value.entries.map(function (pair) { return repr(pair[0]) + ': ' + repr(pair[1]); }).join(', ') + '}';
  }
  if (typeof value === 'object') {
    return '{' + Object.keys(value).map(function (key) { return quote(key) + ': ' + repr(value[key]); }).join(', ') + '}';
  }
  return String(value);
}

function toNumber(value, integer, fallback, hasFallback, name) {
  var number = NaN;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'boolean') number = value ? 1 : 0;
  else if (typeof value === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(value)) number = Number(value);
  else if (typeof value === 'string' && /^\s*[-+]?(inf|infinity|nan)\s*$/i.test(value)) {
    number = /nan/i.test(value) ? NaN : /^\s*-/.test(value) ? -Infinity : Infinity;
  }
  if (isNaN(number) && !(typeof value === 'string' && /nan/i.test(value))) {
    if (hasFallback) return fallback;
    throw TemplateError(name + ' got a value that is not a number: ' + text(value));
  }
  return integer ? (number < 0 ? Math.ceil(number) : Math.floor(number)) : number;
}

function member(target, key) {
  if (target === UNDEFINED || target === null) return UNDEFINED;
  if (target instanceof Dict) return target.lookup(key);
  if (Array.isArray(target) || typeof target === 'string') {
    if (typeof key !== 'number' || key % 1 !== 0) return UNDEFINED;
    var index = key < 0 ? target.length + key : key;
    return index >= 0 && index < target.length ? (typeof target === 'string' ? target.charAt(index) : target[index]) : UNDEFINED;
  }
  if (typeof target === 'object') {
    var name = typeof key === 'string' ? key : text(key);
    return Object.prototype.hasOwnProperty.call(target, name) ? target[name] : UNDEFINED;
  }
  return UNDEFINED;
}

function contains(container, item) {
  if (typeof container === 'string') return typeof item === 'string' && container.indexOf(item) >= 0;
  if (Array.isArray(container)) {
    for (var i = 0; i < container.length; i++) if (equal(container[i], item)) return true;
    return false;
  }
  if (container instanceof Dict) return container.has(item);
  if (isPlainObject(container)) return typeof item === 'string' && Object.prototype.hasOwnProperty.call(container, item);
  throw TemplateError('"in" needs a text, a list or a dict');
}

function length(value) {
  if (typeof value === 'string' || Array.isArray(value)) return value.length;
  if (value instanceof Dict) return value.entries.length;
  if (isPlainObject(value)) return Object.keys(value).length;
  throw TemplateError('length of a value that has none');
}

function roundTo(value, precision, method) {
  var number = toNumber(value, false, 0, false, 'round');
  var scale = Math.pow(10, precision || 0);
  var scaled = number * scale;
  var rounded;
  if (method === 'floor') rounded = Math.floor(scaled);
  else if (method === 'ceil') rounded = Math.ceil(scaled);
  else if (method === 'half') rounded = Math.round(scaled * 2) / 2;
  else rounded = scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
  return rounded / scale;
}

function fromJson(value) {
  try {
    return JSON.parse(String(value));
  } catch (error) {
    throw TemplateError('from_json got text that is not JSON');
  }
}

function toJson(value) {
  if (value === UNDEFINED) return 'null';
  if (value instanceof Dict) {
    var object = {};
    for (var i = 0; i < value.entries.length; i++) object[text(value.entries[i][0])] = value.entries[i][1];
    return JSON.stringify(object);
  }
  return JSON.stringify(value);
}

var FILTERS = {
  int: function (value, args) {
    return toNumber(value, true, args[0], args.length > 0, 'int');
  },
  float: function (value, args) {
    return toNumber(value, false, args[0], args.length > 0, 'float');
  },
  round: function (value, args) {
    return roundTo(value, args[0] === UNDEFINED ? 0 : args[0], args[1]);
  },
  default: function (value, args) {
    var fallback = args[0] === UNDEFINED ? '' : args[0];
    if (args[1]) return truthy(value) ? value : fallback;
    return value === UNDEFINED ? fallback : value;
  },
  lower: function (value) {
    return text(value).toLowerCase();
  },
  upper: function (value) {
    return text(value).toUpperCase();
  },
  capitalize: function (value) {
    var s = text(value);
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  },
  title: function (value) {
    return text(value).toLowerCase().replace(/(^|[^a-z0-9])([a-z])/g, function (all, before, letter) {
      return before + letter.toUpperCase();
    });
  },
  string: function (value) {
    return text(value);
  },
  trim: function (value) {
    return text(value).replace(/^\s+|\s+$/g, '');
  },
  abs: function (value) {
    return Math.abs(toNumber(value, false, 0, false, 'abs'));
  },
  bool: function (value, args) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    var s = text(value).toLowerCase().replace(/^\s+|\s+$/g, '');
    if (['true', 'yes', 'on', 'enable', '1'].indexOf(s) >= 0) return true;
    if (['false', 'no', 'off', 'disable', '0', 'none'].indexOf(s) >= 0) return false;
    if (args.length > 0) return args[0];
    throw TemplateError('bool got a value that is not a boolean: ' + s);
  },
  tojson: function (value) {
    return toJson(value);
  },
  from_json: function (value) {
    return fromJson(value);
  },
  is_defined: function (value) {
    if (value === UNDEFINED) throw TemplateError('a value is not defined');
    return value;
  },
  replace: function (value, args) {
    return text(value).split(text(args[0])).join(text(args[1]));
  },
  length: function (value) {
    return length(value);
  },
  join: function (value, args) {
    if (!Array.isArray(value)) throw TemplateError('join needs a list');
    return value.map(text).join(args[0] === UNDEFINED ? '' : text(args[0]));
  },
  first: function (value) {
    return member(value, 0);
  },
  last: function (value) {
    return member(value, -1);
  },
  list: function (value) {
    if (Array.isArray(value)) return value.slice();
    if (typeof value === 'string') return value.split('');
    if (value instanceof Dict) return value.entries.map(function (pair) { return pair[0]; });
    if (isPlainObject(value)) return Object.keys(value);
    throw TemplateError('list of a value that is not a sequence');
  },
  min: function (value) {
    if (!Array.isArray(value) || value.length === 0) return UNDEFINED;
    return value.reduce(function (a, b) { return b < a ? b : a; });
  },
  max: function (value) {
    if (!Array.isArray(value) || value.length === 0) return UNDEFINED;
    return value.reduce(function (a, b) { return b > a ? b : a; });
  },
};
FILTERS.d = FILTERS['default'];
FILTERS.to_json = FILTERS.tojson;
FILTERS.count = FILTERS.length;

var FUNCTIONS = {
  float: function (args) {
    return toNumber(args[0], false, args[1], args.length > 1, 'float');
  },
  int: function (args) {
    return toNumber(args[0], true, args[1], args.length > 1, 'int');
  },
  bool: function (args) {
    return FILTERS.bool(args[0], args.slice(1));
  },
  str: function (args) {
    return text(args[0]);
  },
  round: function (args) {
    return roundTo(args[0], args[1] === UNDEFINED ? 0 : args[1], args[2]);
  },
  abs: function (args) {
    return FILTERS.abs(args[0]);
  },
  min: function (args) {
    return FILTERS.min(args.length === 1 ? args[0] : args);
  },
  max: function (args) {
    return FILTERS.max(args.length === 1 ? args[0] : args);
  },
  iif: function (args) {
    var condition = args[0];
    if (condition === null && args.length > 3) return args[3];
    return truthy(condition) ? (args.length > 1 ? args[1] : true) : args.length > 2 ? args[2] : false;
  },
};

var TESTS = {
  defined: function (value) {
    return value !== UNDEFINED;
  },
  undefined: function (value) {
    return value === UNDEFINED;
  },
  none: function (value) {
    return value === null;
  },
  number: function (value) {
    return typeof value === 'number';
  },
  string: function (value) {
    return typeof value === 'string';
  },
  boolean: function (value) {
    return typeof value === 'boolean';
  },
  mapping: function (value) {
    return value instanceof Dict || isPlainObject(value);
  },
  iterable: function (value) {
    return Array.isArray(value) || typeof value === 'string' || value instanceof Dict || isPlainObject(value);
  },
};

// ------------------------------------------------------------- expressions

var KEYWORDS = ['and', 'or', 'not', 'if', 'else', 'in', 'is', 'None', 'none', 'True', 'true', 'False', 'false'];

function tokenize(source) {
  var tokens = [];
  var i = 0;
  while (i < source.length) {
    var c = source.charAt(i);
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    var rest = source.slice(i);
    var match = /^(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?/.exec(rest);
    if (match) {
      tokens.push({ type: 'number', value: Number(match[0]) });
      i += match[0].length;
      continue;
    }
    match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (match) {
      tokens.push({ type: KEYWORDS.indexOf(match[0]) >= 0 ? 'keyword' : 'name', value: match[0] });
      i += match[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      var value = '';
      var j = i + 1;
      for (; j < source.length && source.charAt(j) !== c; j++) {
        var ch = source.charAt(j);
        if (ch === '\\' && j + 1 < source.length) {
          j++;
          var escaped = source.charAt(j);
          value += escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped === 'r' ? '\r' : escaped;
        } else {
          value += ch;
        }
      }
      if (j >= source.length) throw TemplateError('a string without its closing quote');
      tokens.push({ type: 'string', value: value });
      i = j + 1;
      continue;
    }
    match = /^(==|!=|<=|>=|\/\/|\*\*|[<>+\-*\/%~()\[\]{},:.|=])/.exec(rest);
    if (match) {
      tokens.push({ type: 'op', value: match[0] });
      i += match[0].length;
      continue;
    }
    throw TemplateError('unexpected character ' + c);
  }
  tokens.push({ type: 'end', value: null });
  return tokens;
}

function Parser(tokens) {
  this.tokens = tokens;
  this.index = 0;
}

Parser.prototype.peek = function () {
  return this.tokens[this.index];
};

Parser.prototype.next = function () {
  return this.tokens[this.index++];
};

Parser.prototype.is = function (type, value) {
  var token = this.peek();
  return token.type === type && (value === undefined || token.value === value);
};

Parser.prototype.accept = function (type, value) {
  if (this.is(type, value)) return this.next();
  return null;
};

Parser.prototype.expect = function (type, value) {
  var token = this.accept(type, value);
  if (!token) throw TemplateError('expected ' + (value || type) + ', found ' + (this.peek().value === null ? 'the end' : this.peek().value));
  return token;
};

// Every node is a function (scope) → value.

Parser.prototype.expression = function () {
  var value = this.or();
  if (this.accept('keyword', 'if')) {
    var condition = this.or();
    var otherwise = this.accept('keyword', 'else') ? this.expression() : function () { return UNDEFINED; };
    var chosen = value;
    return function (scope) {
      return truthy(condition(scope)) ? chosen(scope) : otherwise(scope);
    };
  }
  return value;
};

Parser.prototype.or = function () {
  var left = this.and();
  while (this.accept('keyword', 'or')) {
    var a = left;
    var b = this.and();
    left = (function (x, y) {
      return function (scope) {
        var v = x(scope);
        return truthy(v) ? v : y(scope);
      };
    })(a, b);
  }
  return left;
};

Parser.prototype.and = function () {
  var left = this.not();
  while (this.accept('keyword', 'and')) {
    var a = left;
    var b = this.not();
    left = (function (x, y) {
      return function (scope) {
        var v = x(scope);
        return truthy(v) ? y(scope) : v;
      };
    })(a, b);
  }
  return left;
};

Parser.prototype.not = function () {
  if (this.accept('keyword', 'not')) {
    var inner = this.not();
    return function (scope) {
      return !truthy(inner(scope));
    };
  }
  return this.comparison();
};

Parser.prototype.comparison = function () {
  var left = this.concat();
  for (;;) {
    var token = this.peek();
    var a = left;
    if (token.type === 'op' && ['==', '!=', '<', '>', '<=', '>='].indexOf(token.value) >= 0) {
      this.next();
      left = compare(token.value, a, this.concat());
    } else if (token.type === 'keyword' && token.value === 'in') {
      this.next();
      left = membership(a, this.concat(), false);
    } else if (token.type === 'keyword' && token.value === 'not' && this.tokens[this.index + 1].value === 'in') {
      this.index += 2;
      left = membership(a, this.concat(), true);
    } else if (token.type === 'keyword' && token.value === 'is') {
      this.next();
      var negate = !!this.accept('keyword', 'not');
      var nameToken = this.next();
      var name = nameToken.type === 'keyword' ? nameToken.value.toLowerCase() : nameToken.value;
      var test = TESTS[name];
      if (!test) throw TemplateError('unsupported test "is ' + name + '"');
      left = (function (x, t, n) {
        return function (scope) {
          return t(x(scope)) !== n;
        };
      })(a, test, negate);
    } else {
      return left;
    }
  }
};

function compare(op, a, b) {
  return function (scope) {
    var x = a(scope);
    var y = b(scope);
    if (op === '==') return equal(x, y);
    if (op === '!=') return !equal(x, y);
    if (x === UNDEFINED || y === UNDEFINED || x === null || y === null) throw TemplateError('cannot compare ' + text(x) + ' and ' + text(y));
    if (typeof x !== typeof y && !(typeof x !== 'string' && typeof y !== 'string')) {
      throw TemplateError('cannot compare a text with a number');
    }
    if (op === '<') return x < y;
    if (op === '>') return x > y;
    if (op === '<=') return x <= y;
    return x >= y;
  };
}

function membership(a, b, negate) {
  return function (scope) {
    return contains(b(scope), a(scope)) !== negate;
  };
}

Parser.prototype.concat = function () {
  var left = this.additive();
  while (this.accept('op', '~')) {
    var a = left;
    var b = this.additive();
    left = (function (x, y) {
      return function (scope) {
        return text(x(scope)) + text(y(scope));
      };
    })(a, b);
  }
  return left;
};

Parser.prototype.additive = function () {
  var left = this.multiplicative();
  for (;;) {
    var token = this.peek();
    if (token.type !== 'op' || (token.value !== '+' && token.value !== '-')) return left;
    this.next();
    left = arithmetic(token.value, left, this.multiplicative());
  }
};

Parser.prototype.multiplicative = function () {
  var left = this.unary();
  for (;;) {
    var token = this.peek();
    if (token.type !== 'op' || ['*', '/', '//', '%', '**'].indexOf(token.value) < 0) return left;
    this.next();
    left = arithmetic(token.value, left, this.unary());
  }
};

function arithmetic(op, a, b) {
  return function (scope) {
    var x = a(scope);
    var y = b(scope);
    if (op === '+' && typeof x === 'string' && typeof y === 'string') return x + y;
    if (op === '+' && Array.isArray(x) && Array.isArray(y)) return x.concat(y);
    if (typeof x === 'boolean') x = x ? 1 : 0;
    if (typeof y === 'boolean') y = y ? 1 : 0;
    if (typeof x !== 'number' || typeof y !== 'number') {
      throw TemplateError('cannot compute ' + text(x) + ' ' + op + ' ' + text(y));
    }
    if ((op === '/' || op === '//' || op === '%') && y === 0) throw TemplateError('division by zero');
    if (op === '+') return x + y;
    if (op === '-') return x - y;
    if (op === '*') return x * y;
    if (op === '/') return x / y;
    if (op === '//') return Math.floor(x / y);
    if (op === '**') return Math.pow(x, y);
    var r = x % y;
    return r !== 0 && r < 0 !== y < 0 ? r + y : r;
  };
}

Parser.prototype.unary = function () {
  if (this.accept('op', '-')) {
    var inner = this.unary();
    return function (scope) {
      var v = inner(scope);
      if (typeof v !== 'number') throw TemplateError('cannot negate ' + text(v));
      return -v;
    };
  }
  if (this.accept('op', '+')) return this.unary();
  return this.postfix();
};

Parser.prototype.args = function () {
  var list = [];
  if (this.accept('op', ')')) return list;
  for (;;) {
    if (this.is('name') && this.tokens[this.index + 1].value === '=') {
      // Keyword arguments are taken by position: default(x, boolean=true), round(1, method='floor').
      this.index += 2;
    }
    list.push(this.expression());
    if (this.accept('op', ')')) return list;
    this.expect('op', ',');
  }
};

function evaluateAll(list, scope) {
  var out = [];
  for (var i = 0; i < list.length; i++) out.push(list[i](scope));
  return out;
}

Parser.prototype.postfix = function () {
  var node = this.primary();
  for (;;) {
    var target = node;
    if (this.accept('op', '.')) {
      var name = this.next();
      if (name.type !== 'name' && name.type !== 'keyword') throw TemplateError('a name after "."');
      if (this.is('op', '(')) {
        this.next();
        node = methodCall(target, name.value, this.args());
      } else {
        node = (function (t, key) {
          return function (scope) {
            return member(t(scope), key);
          };
        })(target, name.value);
      }
    } else if (this.accept('op', '[')) {
      var index = this.expression();
      this.expect('op', ']');
      node = (function (t, k) {
        return function (scope) {
          return member(t(scope), k(scope));
        };
      })(target, index);
    } else if (this.accept('op', '|')) {
      var filterName = this.expect('name').value;
      var filter = FILTERS[filterName];
      if (!filter) throw TemplateError('unsupported filter "' + filterName + '"');
      var filterArgs = this.accept('op', '(') ? this.args() : [];
      node = (function (t, f, a) {
        return function (scope) {
          return f(t(scope), evaluateAll(a, scope));
        };
      })(target, filter, filterArgs);
    } else {
      return node;
    }
  }
};

function methodCall(target, name, args) {
  var supported = ['get', 'lower', 'upper', 'strip', 'startswith', 'endswith', 'split', 'replace', 'keys', 'values', 'items'];
  if (supported.indexOf(name) < 0) throw TemplateError('unsupported method ".' + name + '()"');
  return function (scope) {
    var value = target(scope);
    var a = evaluateAll(args, scope);
    if (name === 'get') {
      var found = member(value, a[0]);
      return found === UNDEFINED ? (a.length > 1 ? a[1] : null) : found;
    }
    if (name === 'keys' || name === 'values' || name === 'items') {
      var pairs = value instanceof Dict ? value.entries : isPlainObject(value) ? Object.keys(value).map(function (k) { return [k, value[k]]; }) : null;
      if (!pairs) throw TemplateError('.' + name + '() of a value that is not a dict');
      return pairs.map(function (pair) { return name === 'keys' ? pair[0] : name === 'values' ? pair[1] : pair; });
    }
    if (typeof value !== 'string') throw TemplateError('.' + name + '() of a value that is not a text');
    if (name === 'lower') return value.toLowerCase();
    if (name === 'upper') return value.toUpperCase();
    if (name === 'strip') return value.replace(/^\s+|\s+$/g, '');
    if (name === 'startswith') return value.indexOf(text(a[0])) === 0;
    if (name === 'endswith') return value.length >= text(a[0]).length && value.slice(value.length - text(a[0]).length) === text(a[0]);
    if (name === 'split') return a.length === 0 || a[0] === null ? value.split(/\s+/).filter(Boolean) : value.split(text(a[0]));
    return value.split(text(a[0])).join(text(a[1]));
  };
}

Parser.prototype.primary = function () {
  var token = this.next();
  if (token.type === 'number' || token.type === 'string') {
    var constant = token.value;
    return function () {
      return constant;
    };
  }
  if (token.type === 'keyword') {
    if (token.value === 'None' || token.value === 'none') return function () { return null; };
    if (token.value === 'True' || token.value === 'true') return function () { return true; };
    if (token.value === 'False' || token.value === 'false') return function () { return false; };
    throw TemplateError('unexpected ' + token.value);
  }
  if (token.type === 'name') {
    var name = token.value;
    if (this.is('op', '(')) {
      this.next();
      var fn = FUNCTIONS[name];
      if (!fn) throw TemplateError('unsupported function ' + name + '()');
      var args = this.args();
      return function (scope) {
        return fn(evaluateAll(args, scope));
      };
    }
    return function (scope) {
      return Object.prototype.hasOwnProperty.call(scope, name) ? scope[name] : UNDEFINED;
    };
  }
  if (token.type === 'op' && token.value === '(') {
    var inner = this.expression();
    this.expect('op', ')');
    return inner;
  }
  if (token.type === 'op' && token.value === '[') {
    var items = [];
    if (!this.accept('op', ']')) {
      for (;;) {
        items.push(this.expression());
        if (this.accept('op', ']')) break;
        this.expect('op', ',');
        if (this.accept('op', ']')) break;
      }
    }
    return function (scope) {
      return evaluateAll(items, scope);
    };
  }
  if (token.type === 'op' && token.value === '{') {
    var pairs = [];
    if (!this.accept('op', '}')) {
      for (;;) {
        var key = this.expression();
        this.expect('op', ':');
        pairs.push([key, this.expression()]);
        if (this.accept('op', '}')) break;
        this.expect('op', ',');
        if (this.accept('op', '}')) break;
      }
    }
    return function (scope) {
      return new Dict(pairs.map(function (pair) { return [pair[0](scope), pair[1](scope)]; }));
    };
  }
  throw TemplateError('unexpected ' + (token.value === null ? 'end' : token.value));
};

function parseExpression(source) {
  var parser = new Parser(tokenize(source));
  var node = parser.expression();
  parser.expect('end');
  return node;
}

// ----------------------------------------------------------------- blocks

/** Text, `{{ }}` and `{% %}` pieces, with Jinja's `-` whitespace control. */
function pieces(source) {
  var out = [];
  var i = 0;
  var trimNext = false;
  while (i < source.length) {
    var start = source.indexOf('{', i);
    while (start >= 0 && '{%#'.indexOf(source.charAt(start + 1)) < 0) start = source.indexOf('{', start + 1);
    var literal = start < 0 ? source.slice(i) : source.slice(i, start);
    if (trimNext) literal = literal.replace(/^\s+/, '');
    trimNext = false;
    if (start < 0) {
      if (literal) out.push({ type: 'text', value: literal });
      break;
    }
    var kind = source.charAt(start + 1);
    var close = kind === '{' ? '}}' : kind === '%' ? '%}' : '#}';
    var end = source.indexOf(close, start + 2);
    if (end < 0) throw TemplateError('a tag without its end');
    var body = source.slice(start + 2, end);
    if (body.charAt(0) === '-') {
      literal = literal.replace(/\s+$/, '');
      body = body.slice(1);
    }
    if (body.charAt(body.length - 1) === '-') {
      trimNext = true;
      body = body.slice(0, -1);
    }
    if (literal) out.push({ type: 'text', value: literal });
    if (kind === '{') out.push({ type: 'output', value: body });
    else if (kind === '%') out.push({ type: 'tag', value: body.replace(/^\s+|\s+$/g, '') });
    i = end + 2;
  }
  return out;
}

/** Parses pieces into statements until one of `stops`; returns { body, stop }. */
function block(list, position, stops) {
  var body = [];
  while (position.index < list.length) {
    var piece = list[position.index++];
    if (piece.type === 'text') {
      body.push((function (value) { return function () { return value; }; })(piece.value));
      continue;
    }
    if (piece.type === 'output') {
      var expression = parseExpression(piece.value);
      body.push((function (e) { return function (scope) { return text(e(scope)); }; })(expression));
      continue;
    }
    var word = /^[a-z]+/.exec(piece.value);
    word = word ? word[0] : '';
    if (stops.indexOf(word) >= 0) return { body: body, stop: piece };
    if (word === 'set') {
      var match = /^set\s+([A-Za-z_][A-Za-z0-9_]*)\s*=([\s\S]*)$/.exec(piece.value);
      if (!match) throw TemplateError('only {% set name = expression %} is supported');
      body.push((function (name, e) {
        return function (scope) {
          scope[name] = e(scope);
          return '';
        };
      })(match[1], parseExpression(match[2])));
      continue;
    }
    if (word === 'if') {
      var branches = [];
      var condition = parseExpression(piece.value.slice(2));
      var otherwise = null;
      for (;;) {
        var part = block(list, position, ['elif', 'else', 'endif']);
        if (!part.stop) throw TemplateError('{% if %} without {% endif %}');
        branches.push([condition, part.body]);
        var stopWord = /^[a-z]+/.exec(part.stop.value)[0];
        if (stopWord === 'endif') break;
        if (stopWord === 'elif') {
          condition = parseExpression(part.stop.value.slice(4));
          continue;
        }
        var last = block(list, position, ['endif']);
        if (!last.stop) throw TemplateError('{% else %} without {% endif %}');
        otherwise = last.body;
        break;
      }
      body.push((function (b, o) {
        return function (scope) {
          for (var k = 0; k < b.length; k++) {
            if (truthy(b[k][0](scope))) return run(b[k][1], scope);
          }
          return o ? run(o, scope) : '';
        };
      })(branches, otherwise));
      continue;
    }
    throw TemplateError('unsupported tag {% ' + word + ' %}');
  }
  return { body: body, stop: null };
}

function run(body, scope) {
  var out = '';
  for (var i = 0; i < body.length; i++) out += body[i](scope);
  return out;
}

/**
 * Compiles a template. Returns `{ ok: true, render(variables) }`, where
 * render returns the text (and throws an error with code `template` when a
 * filter fails, as HA does), or `{ ok: false, error }` for a template this
 * subset does not understand.
 */
function compile(source) {
  try {
    var list = pieces(String(source));
    var position = { index: 0 };
    var result = block(list, position, []);
    if (result.stop) throw TemplateError('unexpected {% ' + result.stop.value + ' %}');
    var body = result.body;
    return {
      ok: true,
      render: function (variables) {
        var scope = {};
        var keys = Object.keys(variables || {});
        for (var i = 0; i < keys.length; i++) scope[keys[i]] = variables[keys[i]];
        return run(body, scope);
      },
    };
  } catch (error) {
    return { ok: false, error: error };
  }
}

/**
 * The variables of a value template for a payload, as HA's
 * render_with_possible_json_value: `value` (the text) and `value_json` (its
 * JSON, when it is JSON).
 */
function payloadVariables(payload, extra) {
  var variables = { value: payload };
  try {
    variables.value_json = JSON.parse(payload);
  } catch (error) {
    // Not JSON: value_json stays undefined.
  }
  var keys = Object.keys(extra || {});
  for (var i = 0; i < keys.length; i++) variables[keys[i]] = extra[keys[i]];
  return variables;
}

module.exports = {
  compile: compile,
  payloadVariables: payloadVariables,
  text: text,
  truthy: truthy,
  TemplateError: TemplateError,
};
