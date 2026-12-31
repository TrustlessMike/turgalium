import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import test from 'node:test';
import { createTurgaliumServer } from '../src/server/app.js';

test('the intro is seekable, including Safari probes and open-ended ranges', async (t) => {
  const { server, jobStore } = createTurgaliumServer({ enableBackgroundPollers: false });
  t.after(() => {
    jobStore.dispose();
    server.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const path = '/art/turgalium-intro.mp4';
  const url = 'http://127.0.0.1:' + addr.port + path;
  const film = readFileSync('public' + path);
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(head.headers.get('content-length'), String(film.length));
  const end = film.length - 1;
  for (const [range, first, last] of [
    ['0-1', 0, 1], ['-17', end - 16, end], [String(end - 20) + '-', end - 20, end],
    [String(end - 10) + '-' + (end + 1), end - 10, end],
  ] as const) {
    const res = await fetch(url, { headers: { Range: 'bytes=' + range } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes ' + first + '-' + last + '/' + film.length);
    assert.equal(res.headers.get('content-length'), String(last - first + 1));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), film.subarray(first, last + 1));
  }
  const invalid = await fetch(url, { headers: { Range: 'bytes=' + film.length + '-' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */' + film.length);
  const full = await fetch(url, { headers: { Range: 'bytes=0-1', 'If-Range': '"older"' } });
  assert.equal(full.status, 200);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), film);
});
