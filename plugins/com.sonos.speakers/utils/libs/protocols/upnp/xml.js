// A small non-validating XML reader for UPnP: device and service
// descriptions, SOAP envelopes, GENA property sets, DIDL-Lite. Elements,
// attributes, text, CDATA; comments, processing instructions and the
// document type are skipped. Only the five predefined entities and
// character references are expanded, so a document cannot blow up through
// entity definitions.

'use strict';

var MAX_LENGTH = 8 * 1024 * 1024;
var MAX_DEPTH = 64;
var NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function XmlError(message) {
  var error = new Error(message);
  error.name = 'OihError';
  error.code = 'xml';
  return error;
}

function fromCodePoint(code) {
  if (code <= 0xffff) return String.fromCharCode(code);
  var value = code - 0x10000;
  return String.fromCharCode(0xd800 + (value >> 10), 0xdc00 + (value & 0x3ff));
}

/** `&lt;` and `&#x41;` back to text; unknown entities stay as they are. */
function decode(text) {
  if (text.indexOf('&') < 0) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, function (match, ref) {
    if (ref.charAt(0) === '#') {
      var hex = ref.charAt(1) === 'x' || ref.charAt(1) === 'X';
      var code = hex ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return isNaN(code) || code > 0x10ffff ? match : fromCodePoint(code);
    }
    return Object.prototype.hasOwnProperty.call(NAMED, ref) ? NAMED[ref] : match;
  });
}

/** Text for element content and attribute values. */
function escape(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function Element(name, attrs, parent) {
  var colon = name.indexOf(':');
  this.name = name;
  this.prefix = colon >= 0 ? name.slice(0, colon) : '';
  this.local = colon >= 0 ? name.slice(colon + 1) : name;
  this.attrs = attrs;
  this.children = [];
  this.text = '';
  this.parent = parent;
}

function sameName(element, local) {
  return element.local.toLowerCase() === String(local).toLowerCase();
}

/** The first child element with this local name (any prefix, any case), or null. */
Element.prototype.child = function (local) {
  for (var i = 0; i < this.children.length; i++) {
    if (sameName(this.children[i], local)) return this.children[i];
  }
  return null;
};

/** The child elements with this local name; all of them without a name. */
Element.prototype.all = function (local) {
  if (local === undefined) return this.children.slice();
  var out = [];
  for (var i = 0; i < this.children.length; i++) {
    if (sameName(this.children[i], local)) out.push(this.children[i]);
  }
  return out;
};

/** Follows local names down: `root.path('device', 'serviceList')`. */
Element.prototype.path = function () {
  var node = this;
  for (var i = 0; i < arguments.length && node; i++) node = node.child(arguments[i]);
  return node || null;
};

/** The trimmed text of a child (or of this element without a name); '' when absent. */
Element.prototype.value = function (local) {
  var node = local === undefined ? this : this.child(local);
  return node ? node.text.trim() : '';
};

/** An attribute by local name, any prefix and case; null when absent. */
Element.prototype.attr = function (local) {
  var wanted = String(local).toLowerCase();
  var names = Object.keys(this.attrs);
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    var colon = name.indexOf(':');
    if ((colon >= 0 ? name.slice(colon + 1) : name).toLowerCase() === wanted) return this.attrs[name];
  }
  return null;
};

/** Every descendant with this local name, in document order. */
Element.prototype.find = function (local) {
  var out = [];
  (function visit(node) {
    for (var i = 0; i < node.children.length; i++) {
      if (sameName(node.children[i], local)) out.push(node.children[i]);
      visit(node.children[i]);
    }
  })(this);
  return out;
};

function parseAttributes(body) {
  var attrs = {};
  var pattern = /([^\s=]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;
  var match;
  while ((match = pattern.exec(body)) !== null) {
    var value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4] !== undefined ? match[4] : '';
    attrs[match[1]] = decode(value);
  }
  return attrs;
}

/** The index of the `>` that ends the tag opened at `from`, outside quotes; -1 when none. */
function tagEnd(src, from) {
  var quote = '';
  for (var i = from; i < src.length; i++) {
    var c = src.charAt(i);
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
}

/** The end of `<!DOCTYPE …>`, which may hold an internal subset in brackets. */
function doctypeEnd(src, from) {
  var depth = 0;
  for (var i = from; i < src.length; i++) {
    var c = src.charAt(i);
    if (c === '[') depth++;
    else if (c === ']') depth--;
    else if (c === '>' && depth <= 0) return i;
  }
  return -1;
}

/**
 * Parses a document and returns its root element. Throws an OihError with
 * the code `xml` when it is not well formed (unclosed elements, a closing tag
 * without its opening one is tolerated and skipped).
 */
function parse(text) {
  var src = typeof text === 'string' ? text : String(text === null || text === undefined ? '' : text);
  if (src.length > MAX_LENGTH) throw XmlError('the XML document is larger than 8 MiB');
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  var document = new Element('#document', {}, null);
  var top = document;
  var depth = 0;
  var i = 0;
  while (i < src.length) {
    var lt = src.indexOf('<', i);
    if (lt < 0) {
      top.text += decode(src.slice(i));
      break;
    }
    if (lt > i) top.text += decode(src.slice(i, lt));
    var end;
    if (src.substr(lt, 4) === '<!--') {
      end = src.indexOf('-->', lt + 4);
      if (end < 0) throw XmlError('a comment is not closed');
      i = end + 3;
    } else if (src.substr(lt, 9) === '<![CDATA[') {
      end = src.indexOf(']]>', lt + 9);
      if (end < 0) throw XmlError('a CDATA section is not closed');
      top.text += src.slice(lt + 9, end);
      i = end + 3;
    } else if (src.substr(lt, 2) === '<?') {
      end = src.indexOf('?>', lt + 2);
      if (end < 0) throw XmlError('a processing instruction is not closed');
      i = end + 2;
    } else if (src.substr(lt, 2) === '<!') {
      end = doctypeEnd(src, lt + 2);
      if (end < 0) throw XmlError('a declaration is not closed');
      i = end + 1;
    } else if (src.charAt(lt + 1) === '/') {
      end = src.indexOf('>', lt);
      if (end < 0) throw XmlError('a closing tag is not closed');
      var closing = src.slice(lt + 2, end).trim();
      var node = top;
      while (node !== document && node.name !== closing) node = node.parent;
      if (node !== document) {
        while (top !== node) {
          top = top.parent;
          depth--;
        }
        top = node.parent;
        depth--;
      }
      i = end + 1;
    } else {
      end = tagEnd(src, lt + 1);
      if (end < 0) throw XmlError('a tag is not closed');
      var body = src.slice(lt + 1, end);
      var selfClosing = body.charAt(body.length - 1) === '/';
      if (selfClosing) body = body.slice(0, -1);
      var space = body.search(/[\s]/);
      var name = space < 0 ? body : body.slice(0, space);
      if (name === '') throw XmlError('a tag has no name');
      var element = new Element(name, space < 0 ? {} : parseAttributes(body.slice(space)), top);
      top.children.push(element);
      if (!selfClosing) {
        depth++;
        if (depth > MAX_DEPTH) throw XmlError('the XML document is nested too deeply');
        top = element;
      }
      i = end + 1;
    }
  }
  if (top !== document) throw XmlError('<' + top.name + '> is not closed');
  for (var k = 0; k < document.children.length; k++) {
    document.children[k].parent = null;
    return document.children[k];
  }
  throw XmlError('the document has no element');
}

module.exports = {
  parse: parse,
  escape: escape,
  decode: decode,
  Element: Element,
  XmlError: XmlError,
};
