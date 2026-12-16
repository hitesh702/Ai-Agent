// Unit tests supply their own fakes. No real TCP, TLS or SMTP connections.
const { Socket } = process.getBuiltinModule("node:net");
Socket.prototype.connect = function () {
  throw new Error("External network disabled in unit tests");
};
