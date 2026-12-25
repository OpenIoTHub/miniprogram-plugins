// A KNXnet/IP tunnel on one datagram channel. Control frames go to the
// gateway; tunnelling frames go to the data endpoint from the connect reply.

'use strict';

var protocol = require('./protocol.js');

function Tunnel(link, host, port) {
  this.link = link;
  this.host = host;
  this.port = port || 3671;
  this.socket = null;
  this.id = 0;
  this.sequence = 0;
  this.dataHost = host;
  this.dataPort = this.port;
  this.waiters = [];
  this.onTelegram = null;
  this.timer = null;
}

Tunnel.prototype.open = function () {
  var self = this;
  return this.link.datagram().then(function (socket) {
    self.socket = socket;
    socket.onMessage(function (message) {
      self.onFrame(new Uint8Array(message.data));
    });
    return self.roundTrip(protocol.connectRequest(), self.host, self.port, protocol.CONNECT_RESPONSE).then(function (frame) {
      var result = protocol.connectResult(frame);
      self.id = result.channel;
      if (result.host) self.dataHost = result.host;
      if (result.port) self.dataPort = result.port;
      self.timer = setInterval(function () {
        if (self.socket) self.socket.send(self.host, self.port, protocol.stateRequest(self.id));
      }, 50000);
      return self;
    });
  });
};

/**
 * Every tunnelling request is acknowledged, also confirmations (L_Data.con)
 * that carry no group telegram, or the gateway repeats it and drops the
 * tunnel. Other frames go to the waiter for that service (and, for a
 * tunnelling ACK, that sequence); anything else is ignored.
 */
Tunnel.prototype.onFrame = function (frame) {
  var service = protocol.serviceOf(frame);
  if (service === protocol.TUNNEL) {
    if (frame.length < 10 || frame[7] !== this.id) return;
    this.socket.send(this.dataHost, this.dataPort, protocol.tunnelAck(this.id, frame[8]));
    var telegram = protocol.telegramOf(frame);
    if (telegram && this.onTelegram) this.onTelegram(telegram);
    return;
  }
  for (var i = 0; i < this.waiters.length; i++) {
    var waiter = this.waiters[i];
    if (waiter.service !== service) continue;
    if (waiter.sequence !== undefined && (frame.length < 10 || frame[7] !== this.id || frame[8] !== waiter.sequence)) continue;
    this.waiters.splice(i, 1);
    waiter.resolve(frame);
    return;
  }
};

Tunnel.prototype.roundTrip = function (frame, host, port, service, sequence) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      var index = self.waiters.indexOf(waiter);
      if (index >= 0) self.waiters.splice(index, 1);
      reject(protocol.KnxError('timeout', 'the KNX gateway did not answer'));
    }, 5000);
    var waiter = {
      service: service,
      sequence: sequence,
      resolve: function (answer) {
        clearTimeout(timer);
        resolve(answer);
      },
    };
    self.waiters.push(waiter);
    self.socket.send(host, port, frame);
  });
};

Tunnel.prototype.write = function (group, data, short) {
  var sequence = this.sequence & 0xff;
  this.sequence = (this.sequence + 1) & 0xff;
  var frame = protocol.tunnelRequest(this.id, sequence, group, data, false, short);
  return this.roundTrip(frame, this.dataHost, this.dataPort, protocol.TUNNEL_ACK, sequence);
};

Tunnel.prototype.read = function (group) {
  var sequence = this.sequence & 0xff;
  this.sequence = (this.sequence + 1) & 0xff;
  var frame = protocol.tunnelRequest(this.id, sequence, group, null, true);
  return this.roundTrip(frame, this.dataHost, this.dataPort, protocol.TUNNEL_ACK, sequence);
};

Tunnel.prototype.close = function () {
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
  if (this.socket && this.id) {
    try {
      this.socket.send(this.host, this.port, protocol.disconnectRequest(this.id));
    } catch (error) {
      // The channel may already be closed.
    }
  }
  if (this.socket) this.socket.close();
  this.socket = null;
};

module.exports = { Tunnel: Tunnel };
