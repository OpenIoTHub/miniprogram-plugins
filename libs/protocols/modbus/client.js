// One Modbus conversation: TCP through libs/net, or RTU on a serial channel
// from link.serial.open. Requests run one at a time.

'use strict';

var net = require('../../net/index.js');
var protocol = require('./protocol.js');

function concat(left, right) {
  var out = new Uint8Array(left.length + right.length);
  out.set(left);
  out.set(right, left.length);
  return out;
}

function Client(options) {
  this.link = options.link;
  this.host = options.host;
  this.port = options.port || 502;
  this.unit = options.unit === undefined ? 1 : options.unit;
  this.serial = options.serial || null;
  this.timeout = options.timeout || 4000;
  this.connection = null;
  this.buffer = new Uint8Array(0);
  this.transaction = 1;
  this.queue = Promise.resolve();
  this.wait = null;
}

Client.prototype.open = function () {
  var self = this;
  if (this.serial) {
    return this.link.serial.open(this.serial, { baudRate: this.baudRate || 9600 }).then(function (channel) {
      self.connection = channel;
      channel.onMessage(function (event) {
        self.onBytes(new Uint8Array(event.message));
      });
      return self;
    });
  }
  var connection = net.connect(this.link, this.host, this.port, { route: 'link', timeout: this.timeout });
  this.connection = connection;
  connection.on('data', function (chunk) {
    self.onBytes(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
  });
  connection.on('close', function (info) {
    if (self.wait) self.wait.reject(info.error || protocol.ModbusError('closed', 'the connection closed'));
  });
  return connection.opened().then(function () {
    return self;
  });
};

/**
 * TCP frames of other transactions (late answers) are skipped until the one
 * awaited. RTU has no framing to resynchronise on, so a bad CRC drops
 * everything buffered.
 */
Client.prototype.onBytes = function (chunk) {
  this.buffer = concat(this.buffer, chunk);
  while (this.wait) {
    var waiter = this.wait;
    var frame;
    try {
      frame = this.serial ? protocol.rtuTake(this.buffer) : protocol.tcpTake(this.buffer);
    } catch (error) {
      this.buffer = new Uint8Array(0);
      this.wait = null;
      waiter.reject(error);
      return;
    }
    if (!frame) return;
    this.buffer = frame.rest;
    if (!this.serial && frame.transaction !== waiter.transaction) continue;
    this.wait = null;
    waiter.resolve(frame.pdu);
  }
};

Client.prototype.pdu = function (request) {
  var self = this;
  var transaction = this.transaction;
  this.transaction = (this.transaction + 1) & 0xffff;
  var frame = this.serial ? protocol.rtuFrame(this.unit, request) : protocol.tcpFrame(transaction, this.unit, request);
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      if (self.wait && self.wait.transaction === transaction) {
        self.wait = null;
        reject(protocol.ModbusError('timeout', 'the device did not answer'));
      }
    }, self.timeout);
    self.wait = {
      transaction: transaction,
      resolve: function (pdu) {
        clearTimeout(timer);
        resolve(pdu);
      },
      reject: function (error) {
        clearTimeout(timer);
        reject(error);
      },
    };
    if (self.serial) self.buffer = new Uint8Array(0);
    var write = self.connection.write(frame);
    if (write && typeof write.then === 'function') {
      write.catch(function (error) {
        self.wait = null;
        reject(error);
      });
    }
  });
};

Client.prototype.exchange = function (request) {
  var self = this;
  var run = this.queue.then(function () {
    return self.pdu(request).then(protocol.payloadOf);
  });
  this.queue = run.then(
    function () {},
    function () {},
  );
  return run;
};

Client.prototype.read = function (row) {
  var self = this;
  var count = row.dataType === 'bool' ? 1 : row.count;
  return this.exchange(protocol.readPdu(row.inputType, row.address, count)).then(function (payload) {
    return protocol.decodeValue(row, payload);
  });
};

Client.prototype.write = function (row, value) {
  return this.exchange(protocol.writePdu(row, value)).then(function () {
    return value;
  });
};

Client.prototype.close = function () {
  if (this.connection) this.connection.close();
  this.connection = null;
};

module.exports = { Client: Client };
