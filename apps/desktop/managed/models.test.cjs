const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {tmpdir} = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const {installModel} = require('./models.cjs');

const digest = value => createHash('sha256').update(value).digest('hex');
const model = Buffer.from('example model test weights');
const config = Buffer.from('{}');
const entry = data => ({size:data.length, digest:'sha256:' + digest(data)});
const manifest = JSON.stringify({layers:[entry(model)], config:entry(config)});
const release = {repo:'test-model', tag:'test', digest:digest(manifest)};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'graphiti-model-'));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  await fs.mkdir(path.join(root, 'blobs'));
  const blob = path.join(root,'blobs','sha256-' + digest(model));
  const installed = path.join(root,'manifests','registry.ollama.ai','library',release.repo,release.tag);
  return {root, blob, installed};
}

test('resume a partial layer and publish its pinned manifest only after verification', async t => {
  const {root, blob, installed} = await fixture(t);
  await fs.writeFile(blob + '.download', model.subarray(0,5));
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.pathname.includes('/manifests/')) return new Response(manifest);
    if (url.pathname.endsWith(digest(config))) return new Response(config);
    assert.equal(options.headers.Range,'bytes=5-');
    await assert.rejects(fs.access(installed), {code:'ENOENT'});
    return new Response(model.subarray(5), {
      status:206, headers:{'content-range':'bytes 5-' + (model.length-1) + '/' + model.length}
    });
  });
  await installModel(root, release, new AbortController().signal, () => {});
  assert.deepEqual(await fs.readFile(blob),model);
  assert.equal(await fs.readFile(installed,'utf8'),manifest);
});

test('reject altered bytes and leave the model unregistered', async t => {
  const {root, blob, installed} = await fixture(t);
  t.mock.method(global, 'fetch', async url => new Response(
    url.pathname.includes('/manifests/') ? manifest : Buffer.alloc(model.length)
  ));
  await assert.rejects(installModel(root, release, new AbortController().signal, () => {}), /校验失败/);
  for (const file of [blob, blob + '.download', installed]) await assert.rejects(fs.access(file), {code:'ENOENT'});
});

test('reject a redirect outside the release registry and approved CDN', async t => {
  const {root, installed} = await fixture(t);
  const fetch = t.mock.method(global, 'fetch', async () => Response.redirect('https://example.invalid/file'));
  await assert.rejects(installModel(root, release, new AbortController().signal, () => {}), /下载地址/);
  assert.equal(fetch.mock.callCount(),1);
  await assert.rejects(fs.access(installed), {code:'ENOENT'});
});
