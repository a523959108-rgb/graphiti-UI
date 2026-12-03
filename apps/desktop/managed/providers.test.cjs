const {test} = require('node:test');
const assert = require('node:assert/strict');
const {normalize, presets, probe} = require('./providers.cjs');

function profile(provider) {return normalize({provider,...presets[provider]});}

test('the provider credential stays on its intended endpoint', () => {
  assert.equal(profile('openai').url,presets.openai.url);
  for (const url of ['https://user@example.org/v1','https://example.org/v1?key=x','http://outside.example/v1','file:///tmp/x'])
    assert.throws(()=>normalize({...profile('self'),url}));
  assert.throws(()=>normalize({...profile('openai'),url:'https://other.example/v1'}));
  assert.throws(()=>normalize({...profile('bailian'),url:'https://dashscope.aliyuncs.com.other.org/compatible-mode/v1'}));
  assert.equal(normalize({...profile('bailian'),url:'https://example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'}).provider,'bailian');
});

for (const provider of ['self','openai','bailian']) test(provider + ' checks the extraction and vector interfaces', async () => {
  const calls=[];
  const p=profile(provider);
  const request=async (url,opts)=>{
    calls.push(url);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,provider==='self'?undefined:'Bearer fixture');
    const payload=JSON.parse(opts.body);
    assert.equal(payload.model,url.endsWith('/embeddings')?p.embedding:p.chat);
    const result = url.endsWith('/embeddings') ? {data:[{embedding:[0.1,0.2]}]} : provider==='openai' ? {output:[{content:[{type:'output_text',text:'{"ok":true}'}]}]} : {choices:[{message:{content:'{"ok":true}'}}]};
    return Response.json(result);
  };
  assert.equal(await probe(p,provider==='self'?'':'fixture',request),2);
  assert.deepEqual(calls,[p.url+(provider==='openai'?'/responses':'/chat/completions'),p.url+'/embeddings']);
});

test('missing credentials, access denial and malformed vectors give actionable errors', async () => {
  await assert.rejects(probe(profile('openai'),'',()=>assert.fail('unexpected request')),/API Key/);
  await assert.rejects(probe(profile('bailian'),'fixture',()=>new Response('private upstream body',{status:401})),e=>e.message.includes('401') && !e.message.includes('private'));
  await assert.rejects(probe(profile('self'),'',url=>Response.json(url.endsWith('/embeddings')?{data:[{embedding:['x']}]}:{choices:[{message:{content:'{"ok":true}'}}]})),/有效的数值向量/);
});
