// Import the pinned Ollama OCI manifests into our private model store.
// Only these digest-pinned release inputs are accepted. Never accept a registry URL from the UI.
const path = require('node:path');
const {createReadStream} = require('node:fs');
const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');

const registry = 'https://registry.ollama.ai';
const hosts = new Set(['registry.ollama.ai', 'dd20bb891979d25aebc8bec07b2b3bbc.r2.cloudflarestorage.com']);
const releases = [
  {repo:'qwen2.5', tag:'7b', digest:'845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e'},
  {repo:'qwen3-embedding', tag:'0.6b', digest:'ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d'}
];

async function get(url, signal, headers = {}) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port || target.username || target.password || !hosts.has(target.hostname))
      throw Error('模型发行资产的下载地址未通过核验。');
    const response = await fetch(target, {headers, signal, redirect:'manual'});
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) break;
    url = new URL(location, target);
  }
  throw Error('模型下载重定向异常。');
}

async function fileSize(file) {
  try { return (await fs.stat(file)).size; }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
}

async function fileDigest(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, {signal})) hash.update(chunk);
  return hash.digest('hex');
}

async function fetchBlob(directory, base, layer, signal, report) {
  if (!/^sha256:[0-9a-f]{64}$/.test(layer.digest) || !Number.isSafeInteger(layer.size) || layer.size <= 0)
    throw Error('模型清单中的文件标识或大小异常。');
  const expected = layer.digest.slice(7);
  const dest = path.join(directory, 'sha256-' + expected);
  // A finished file enters this private directory only after the checksum succeeds.
  if (await fileSize(dest) === layer.size) return;
  const partial = dest + '.download';
  let offset = await fileSize(partial);
  if (offset > layer.size) { await fs.truncate(partial, 0); offset = 0; }
  if (offset < layer.size) {
    const space = await fs.statfs(directory);
    if (space.bavail * space.bsize < layer.size - offset + 64 * 1024 * 1024)
      throw Error('模型下载空间不足，请释放磁盘空间后重试。');
    const response = await get(base + '/blobs/' + layer.digest, signal, offset ? {Range:'bytes=' + offset + '-'} : {});
    if (response.status === 200) offset = 0;
    else if (response.status !== 206 || !response.headers.get('content-range')?.startsWith('bytes ' + offset + '-')) {
      await response.body?.cancel();
      throw Error('模型文件下载失败，HTTP ' + response.status + '。请重试。');
    }
    const file = await fs.open(partial, offset ? 'a' : 'w', 0o600);
    try {
      for await (const chunk of response.body) {
        if (offset + chunk.length > layer.size) throw Error('模型文件超过清单大小。');
        let written = 0;
        while (written < chunk.length) {
          const result = await file.write(chunk, written, chunk.length - written);
          written += result.bytesWritten;
        }
        offset += chunk.length;
        report(offset);
      }
    } finally { await file.close(); }
  }
  if (offset !== layer.size) throw Error('模型文件未下载完整，可继续下载。');
  if (await fileDigest(partial, signal) !== expected) {
    await fs.unlink(partial);
    throw Error('模型文件校验失败，请重新下载。');
  }
  await fs.rename(partial, dest);
}

async function installModel(root, release, signal, notify) {
  const base = registry + '/v2/library/' + release.repo;
  const response = await get(base + '/manifests/' + release.tag, signal);
  if (!response.ok) throw Error('读取模型清单失败，HTTP ' + response.status);
  const manifest = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(manifest).digest('hex') !== release.digest) throw Error('模型清单摘要不匹配。');
  const {config, layers} = JSON.parse(manifest);
  const blobs = path.join(root, 'blobs');
  await fs.mkdir(blobs, {recursive:true});
  const entries = [...layers, config];
  const total = entries.reduce((sum, entry) => sum + entry.size, 0);
  let completed = 0;
  let lastPercent = -1;
  for (const entry of entries) {
    await fetchBlob(blobs, base, entry, signal, bytes => {
      const percent = Math.floor(100 * (completed + bytes) / total);
      if (percent !== lastPercent) { notify(percent); lastPercent = percent; }
    });
    completed += entry.size;
  }
  const directory = path.join(root, 'manifests', 'registry.ollama.ai', 'library', release.repo);
  await fs.mkdir(directory, {recursive:true});
  const target = path.join(directory, release.tag);
  await fs.writeFile(target + '.new', manifest, {mode:0o600});
  await fs.rename(target + '.new', target);
}
module.exports = {installModel, releases};
