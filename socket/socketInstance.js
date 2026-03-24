// This module exports the Socket.IO instance so it can be used in routes
let ioInstance = null;

const setIO = (io) => {
  ioInstance = io;
};

const getIO = () => {
  return ioInstance;
};

module.exports = { setIO, getIO };

