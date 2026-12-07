'use strict';

// Unraid's docker page is HTML, not an API. The same markers the native
// plugin reads: docker.push({name,id}) and the state / exec / hand /
// docker_readmore elements, in order. Each container has two read-more
// blocks; the port is the even one, as "ip:port/TCP".

const PUSH = /docker\.push\(\{name:'([^']*)',id:'([^']*)'/g;
const PORT = /(\d+\.\d+\.\d+\.\d+):(\d+)\/TCP/;

function elements(html, className) {
  const re = new RegExp(
    '<([a-zA-Z0-9]+)([^>]*\\bclass="[^"]*\\b' + className + '\\b[^"]*"[^>]*)>([\\s\\S]*?)</\\1>',
    'g',
  );
  const found = [];
  let match = re.exec(html);
  while (match) {
    found.push({ attrs: match[2], inner: match[3] });
    match = re.exec(html);
  }
  return found;
}

function textOf(inner) {
  return String(inner)
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function attr(attrs, name) {
  const match = new RegExp('\\b' + name + '="([^"]*)"').exec(attrs);
  return match ? match[1] : '';
}

/** @returns {{name:string,id:string,status:string,port:number,running:boolean}[]} */
function parseContainers(html) {
  const source = String(html || '');
  const ids = {};
  let push = PUSH.exec(source);
  while (push) {
    ids[push[1]] = push[2];
    push = PUSH.exec(source);
  }
  PUSH.lastIndex = 0;
  const states = elements(source, 'state');
  const names = elements(source, 'exec');
  const hands = elements(source, 'hand');
  const reads = elements(source, 'docker_readmore');
  const count = Math.min(states.length, names.length, hands.length);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const name = textOf(names[i].inner);
    if (!name) continue;
    let port = 0;
    const block = reads[i * 2];
    if (block) {
      const found = PORT.exec(textOf(block.inner));
      if (found) port = Number(found[2]);
    }
    const status = textOf(states[i].inner);
    const id = ids[name] || attr(hands[i].attrs, 'id');
    out.push({
      name: name,
      id: id,
      status: status,
      port: port,
      running: status.toLowerCase() === 'started',
    });
  }
  return out;
}

function csrfToken(html) {
  const match = /var csrfToken = "(.*?)";/.exec(String(html || ''));
  return match && match[1] ? match[1] : '';
}

function cookieHeader(header) {
  if (!header || typeof header !== 'object') return '';
  let raw = '';
  const keys = Object.keys(header);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === 'set-cookie') raw = header[keys[i]];
  }
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const parts = [];
  for (let i = 0; i < list.length; i += 1) {
    const pieces = String(list[i]).split(/,(?=\s*[^;,]+=)/);
    for (let j = 0; j < pieces.length; j += 1) {
      const first = pieces[j].split(';')[0].trim();
      if (first) parts.push(first);
    }
  }
  return parts.join('; ');
}

module.exports = {
  parseContainers: parseContainers,
  csrfToken: csrfToken,
  cookieHeader: cookieHeader,
};
