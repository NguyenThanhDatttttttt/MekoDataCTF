if (process.platform !== 'win32') throw new Error('Windows only');
const path = require('path');
const Module = require('module');
const resolve = Module._resolveFilename;
const sqlite = require.resolve('./website-deps/node_modules/better-sqlite3');
Module._resolveFilename = function (request, parent, ...options) {
  if (request === 'better-sqlite3') return sqlite;
  return resolve.call(this, request, parent, ...options);
};
const website = path.resolve(__dirname, '../platform/MekoDataCTF_Website');
process.chdir(website);
process.env.FORCAD_URL = process.env.FORCAD_URL || 'http://127.0.0.1:18080';

