'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var discover = require('../utils/discover.js');
var netfs = require('../utils/netfs_client.js');

async function withContext(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }
  var ctx = { endpoint: endpoint, link: endpoint.link };
  var link = linkClient.of(ctx);
  var client = net.create(link);
  try {
    return await fn({
      link: link,
      client: client,
      target: netfs.inferFromEndpoint(endpoint),
    });
  } finally {
    client.close();
  }
}

async function openSession(client, target, args) {
  var a = args || {};
  var protocol = a.protocol || target.protocol || 'auto';
  var port = a.port || target.port || (protocol !== 'auto' ? netfs.defaultPortFor(protocol) : 0);
  var session = new netfs.NetFsSession(client, {
    host: a.host || target.host,
    port: port,
    protocol: protocol,
    share: a.share || target.share || '',
    path: a.base_path || target.path || '/',
    username: a.username !== undefined ? a.username : target.username || '',
    password: a.password || '',
    domain: a.domain || '',
  });
  var info = await session.connect();
  return { session: session, info: info };
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withContext(endpoint, async function ({ link, client, target }) {
    if (name === 'discover') {
      var servers = await discover.discoverAll(link, {
        timeout: a.timeout_ms || 2500,
      });
      return { count: servers.length, servers: servers };
    }

    var opened = await openSession(client, target, a);
    var session = opened.session;
    try {
      if (name === 'get_info') {
        return opened.info;
      }

      if (name === 'list_shares') {
        var shares = await session.listShares();
        return { protocol: session.protocol, count: shares.length, shares: shares };
      }

      if (name === 'list_files') {
        var path = a.path || (session.protocol === 'sftp' ? session.homePath : '/');
        var entries = await session.listDir(path);
        return {
          protocol: session.protocol,
          share: session.share,
          path: path,
          count: entries.length,
          entries: entries,
        };
      }

      if (name === 'read_text_file') {
        var text = await session.readText(a.path, { maxBytes: a.max_bytes || 262144 });
        return { path: a.path, length: text.length, content: text };
      }

      if (name === 'write_text_file') {
        var res = await session.writeText(a.path, a.content || '');
        return Object.assign({ path: a.path }, res);
      }

      if (name === 'create_folder') {
        await session.mkdir(a.path);
        return { ok: true, path: a.path };
      }

      if (name === 'rename_path') {
        await session.rename(a.old_path, a.new_path);
        return { ok: true, old_path: a.old_path, new_path: a.new_path };
      }

      if (name === 'delete_path') {
        await session.remove(a.path, !!a.is_dir);
        return { ok: true, path: a.path };
      }

      throw new Error('Unknown tool "' + name + '".');
    } finally {
      session.close();
    }
  });
}

module.exports = { call: call };
