const {createHash} = require('node:crypto');

const presets = {
  self: {name:'自建兼容服务', url:'http://127.0.0.1:11434/v1', chat:'qwen2.5:7b', embedding:'qwen3-embedding:0.6b', tip:'已有 Ollama 或其他兼容服务时使用。填入该服务已部署的两个模型。'},
  openai: {name:'OpenAI', url:'https://api.openai.com/v1', chat:'gpt-4.1-mini', embedding:'text-embedding-3-small', tip:'适合已有 OpenAI API 账户的用户。同一把 Key 可以测试结构化抽取和向量检索。'},
  bailian: {name:'阿里云百炼', url:'https://dashscope.aliyuncs.com/compatible-mode/v1', chat:'qwen-plus', embedding:'text-embedding-v4', tip:'适合使用中文千问模型的百炼用户。预设为北京按量付费端点，也可填写对应业务空间的兼容地址。'}
};

function normalize(input) {
  if (!input || !Object.hasOwn(presets,input.provider)) throw Error('请选择模型来源。');
  let url;
  try { url = new URL(input.url); } catch { throw Error('请填写完整的模型服务 Base URL。'); }
  const loopback = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || /[\s${}]/.test(input.url) ||
      (url.protocol !== 'https:' && !(input.provider === 'self' && loopback && url.protocol === 'http:')))
    throw Error('请使用 HTTPS 地址。本机回环服务也可使用 HTTP。密钥请填入 API Key 栏。');
  const base = url.href.replace(/\/+$/, '');
  if (input.provider === 'openai' && base !== presets.openai.url) throw Error('OpenAI 预设使用官方 Base URL。自定义地址请选择自建服务。');
  if (input.provider === 'bailian' && !(/^(dashscope(?:-intl|-us)?\.aliyuncs\.com|[a-z0-9-]+\.[a-z0-9-]+\.maas\.aliyuncs\.com)$/.test(url.hostname) && url.pathname.replace(/\/+$/,'') === '/compatible-mode/v1' && !url.port))
    throw Error('请填写百炼控制台给出的 HTTPS 兼容端点。');
  for (const name of ['chat','embedding'])
    if (typeof input[name] !== 'string' || !/^[a-zA-Z0-9][\w./:@+-]{0,199}$/.test(input[name].trim())) throw Error('请填写服务提供的抽取模型和向量模型 ID。');
  return {provider:input.provider, url:base, chat:input.chat.trim(), embedding:input.embedding.trim()};
}

function fingerprint(...values) { return createHash('sha256').update(JSON.stringify(values)).digest('hex'); }

async function probe(profile, key, request=fetch) {
  if (profile.provider !== 'self' && !key) throw Error('请在 API Key 栏填写此服务的密钥。');
  async function post(route, body, label) {
    let res;
    try {
      res = await request(profile.url + route, {method:'POST', redirect:'error', signal:AbortSignal.timeout(120000),
        headers:{'Content-Type':'application/json', ...(key ? {Authorization:'Bearer ' + key} : {})}, body:JSON.stringify(body)});
    } catch { throw Error(label + '连接失败，请检查地址、网络及服务是否已启动。'); }
    if (!res.ok) {
      const reason = ({401:'请检查 API Key',403:'请检查密钥权限和地域',404:'请检查 Base URL 和模型 ID',429:'请检查配额或稍后重试'})[res.status] || '请检查模型是否支持该接口';
      throw Error(label + '返回 HTTP ' + res.status + '，' + reason + '。');
    }
    try { return await res.json(); } catch { throw Error(label + '响应不是有效的 JSON。'); }
  }
  const prompt='Return only the JSON object {"ok":true}.';
  let result;
  if (profile.url === presets.openai.url) {
    const data = await post('/responses', {model:profile.chat,input:prompt,text:{format:{type:'json_schema',name:'connection',strict:true,schema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false}}}}, '抽取模型');
    result = data.output?.flatMap(x=>x.content||[]).find(x=>x.type==='output_text')?.text;
  } else {
    const data = await post('/chat/completions', {model:profile.chat,messages:[{role:'user',content:prompt}],response_format:profile.provider==='bailian' ? {type:'json_object'} : {type:'json_schema',json_schema:{name:'connection',schema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok']}}},temperature:0}, '抽取模型');
    result = data.choices?.[0]?.message?.content;
  }
  try { if (JSON.parse(result).ok !== true) throw Error(); }
  catch { throw Error('抽取模型未返回测试所需的 JSON，请检查模型的结构化输出能力。'); }
  const data = await post('/embeddings', {model:profile.embedding,input:['Graphiti connection test'],encoding_format:'float'}, '向量模型');
  const v = data.data?.[0]?.embedding;
  if (!Array.isArray(v) || !v.length || v.length>32768 || !v.every(Number.isFinite)) throw Error('向量模型未返回有效的数值向量。');
  return v.length;
}
module.exports = {presets, normalize, fingerprint, probe};
