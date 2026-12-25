'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var dbClient = require('../utils/db_client.js');

async function withDb(endpoint, args, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var creds = record && link.available
      ? await link.config.device(record.id).get('creds').catch(function () { return null; })
      : null;
    var hints = Object.assign({}, (record && record.hints) || {}, creds || {});
    if (args && args.username) hints.username = args.username;
    if (args && args.password) hints.password = args.password;
    if (args && args.database) hints.database = args.database;
    var target = dbClient.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withDb(endpoint, a, async function (link, client, target) {
    if (name === 'get_info') return dbClient.getInfo(link, client, target);
    if (name === 'list_databases') {
      var list = await dbClient.listDatabases(link, client, target);
      return { engine: target.engine, count: list.length, items: list };
    }
    if (name === 'query') return dbClient.runQuery(link, client, target, a.statement);
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
