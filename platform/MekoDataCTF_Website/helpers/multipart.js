const Busboy = require('busboy');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { integer } = require('./traffic');

const idleTimeout = integer('UPLOAD_IDLE_TIMEOUT_MS', 10_000, { max: 120_000 });
const totalTimeout = integer('UPLOAD_TIMEOUT_MS', 90_000, { max: 300_000 });
const uploadError = (status, message) => Object.assign(new Error(message), { status });

async function parseMultipart(req, {
  maxBytes = 25 * 1024 * 1024,
  maxFileBytes = maxBytes,
  maxFiles = 5,
  directory,
  idleMs = idleTimeout,
  timeoutMs = totalTimeout,
} = {}) {
  if (Number(req.headers['content-length']) > maxBytes) throw uploadError(413, 'body too large');
  let parser;
  try {
    parser = Busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      limits: { fileSize: maxFileBytes + 1, files: maxFiles, fields: 16, fieldSize: 32 * 1024, parts: maxFiles + 17 },
    });
  } catch (_) {
    throw uploadError(400, 'invalid multipart headers');
  }

  const fields = Object.create(null);
  const files = [];
  const writes = [];
  const controller = new AbortController();
  let failure;
  let idle;
  let size = 0;
  const cleanup = async () => {
    for (const file of files) {
      if (file.path) await fs.promises.rm(file.path, { force: true });
    }
  };
  const stop = error => {
    if (failure) return;
    failure = error;
    req.unpipe(counter);
    counter.unpipe(parser);
    controller.abort();
    counter.destroy();
    queueMicrotask(() => parser.destroy(error));
  };
  const resetIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => stop(uploadError(408, 'upload idle timeout')), idleMs);
  };
  const counter = new Transform({ transform(chunk, encoding, callback) {
    size += chunk.length;
    if (size > maxBytes) return callback(uploadError(413, 'body too large'));
    resetIdle();
    callback(null, chunk);
  } });
  const disconnected = () => stop(uploadError(400, 'upload disconnected'));

  parser.on('file', (field, stream, { filename }) => {
    const file = { field, filename: filename || '', size: 0 };
    files.push(file);
    stream.on('limit', () => stop(uploadError(413, 'file too large')));
    if (directory) {
      file.path = path.join(directory, `.upload-${randomUUID()}`);
      const output = fs.createWriteStream(file.path, { flags: 'wx', mode: 0o600 });
      writes.push(pipeline(stream, output, { signal: controller.signal }).then(() => {
        file.size = output.bytesWritten;
      }, () => stop(uploadError(503, 'could not write upload'))));
    } else {
      // Evidence is stored as a SQLite BLOB. Keep only bytes within its smaller per-file limit.
      const chunks = [];
      stream.on('data', chunk => { chunks.push(chunk); file.size += chunk.length; });
      stream.on('end', () => { file.data = Buffer.concat(chunks, file.size); });
      stream.on('error', () => stop(uploadError(400, 'invalid multipart file')));
    }
  });
  parser.on('field', (name, value, info) => {
    if (info.nameTruncated || info.valueTruncated || Buffer.byteLength(name) > 100) {
      return stop(uploadError(413, 'field too large'));
    }
    fields[name] = value;
  });
  for (const event of ['filesLimit', 'fieldsLimit', 'partsLimit']) {
    parser.on(event, () => stop(uploadError(400, 'too many multipart parts')));
  }

  const finished = new Promise(resolve => {
    parser.on('error', () => stop(uploadError(400, 'invalid multipart body')));
    parser.once('close', resolve);
  });
  counter.on('error', stop);
  req.on('error', disconnected);
  req.on('aborted', disconnected);
  const deadline = setTimeout(() => stop(uploadError(408, 'upload deadline exceeded')), timeoutMs);
  resetIdle();
  if (req.destroyed) disconnected();
  else req.pipe(counter).pipe(parser);

  try {
    await finished;
    await Promise.all(writes);
    if (failure) {
      await cleanup();
      throw failure;
    }
    return { fields, files, cleanup };
  } finally {
    clearTimeout(idle);
    clearTimeout(deadline);
    req.off('error', disconnected);
    req.off('aborted', disconnected);
    counter.destroy();
  }
}

module.exports = { parseMultipart };
