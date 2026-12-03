const id = name => document.getElementById(name);
const call = (action, data) => window.services.call(action, data);
let settings, localBusy=false;
let feedback=null;
function tab(models) {
  id('models').hidden=!models; id('home').hidden=models;
  id('modelsTab').setAttribute('aria-current',models?'page':'false');
  id('homeTab').setAttribute('aria-current',models?'false':'page');
}
function renderProvider() {
  const provider=id('provider').value, managed=provider==='managed';
  const preset=settings.presets[provider], saved=settings.saved?.provider===provider ? settings.saved : null;
  id('remoteFields').hidden=managed; id('test').hidden=managed;
  id('apply').textContent=managed?'安装并启动本机模型':'应用并打开工作台';
  id('tip').textContent=managed?'无需 API Key。自动安装 Qwen2.5 7B 抽取模型和 Qwen3 Embedding 0.6B 向量模型。':preset.tip;
  id('key').value='';
  if (managed) return;
  for (const field of ['url','chat','embedding']) id(field).value=(saved||preset)[field];
  id('url').readOnly=provider==='openai';
  id('disclosure').textContent='测试只发送固定测试文本。应用后，写入和检索所需的文本会发送到所填地址。端点、向量模型或维度改变时使用独立的库，原库保留。';
  keyHint();
}
function keyHint() {
  const saved=settings.saved;
  const reuse=saved?.hasKey && saved.provider===id('provider').value && saved.url===id('url').value.trim().replace(/\/+$/,'');
  id('keyHelp').textContent=reuse?'已保存到 macOS 钥匙串。留空沿用，填入新值可替换。':id('provider').value==='self'?'服务需要鉴权时填写。应用后保存到 macOS 钥匙串。':'填写此服务商提供的 API Key。应用后保存到 macOS 钥匙串。';
}
async function refresh() {
  const s=await call('status');
  const busy=localBusy||s.busy;
  document.body.dataset.ready=String(s.ready);
  id('connectionState').textContent=busy?'正在处理':s.ready?'控制台已启动':'尚未启动';
  const onModels=!id('models').hidden;
  const currentFeedback=feedback?.models===onModels ? feedback : null;
  const message=currentFeedback?.text || (!onModels || busy ? s.progress : '');
  const visible=currentFeedback || busy || !['工作台已就绪','请选择要使用的记忆库','本地记忆服务已就绪'].includes(message);
  const next=visible ? message : '';
  if (id('status').textContent!==next) id('status').textContent=next;
  document.body.dataset.feedback=currentFeedback?.kind || '';
  const labels={start:'本机托管模型',existing:'已有 Graphiti',external:'自建或第三方模型'};
  id('active').textContent=s.ready?(labels[s.currentMode]||'记忆工作台'):'首次使用可直接安装本机模型，也可接入已有服务。';
  id('readyTitle').textContent=s.ready?'工作台已就绪':'设置你的记忆库';
  for(const name of ['existing','start','provider','test','apply','key','chat','embedding','url']) id(name).disabled=busy;
  for(const name of ['desktop','browser']) id(name).disabled=!s.ready||busy;
  id('pause').hidden=!s.downloading;
}
async function act(action,data) {
  const models=!id('models').hidden;
  localBusy=true;feedback=null;
  try {
    await refresh();const result=await call(action,data);
    if (action==='test') feedback={models,kind:'success',text:'抽取模型和向量模型连接成功 · '+result.dimensions+' 维'};
    return true;
  }
  catch(error){feedback={models,kind:'error',text:error.message.replace(/^Error invoking remote method .*?Error: /,'')};return false;}
  finally {localBusy=false; await refresh();}
}
for(const name of ['start','pause','existing','logs','browser','desktop']) id(name).onclick=()=>act(name);
id('homeTab').onclick=()=>{tab(false);void refresh();};
id('modelsTab').onclick=()=>{tab(true);void refresh();};
window.services.onOpenModels(() => { tab(true); id('modelsTab').focus(); void refresh(); });
id('profile').oninput=()=>{if(feedback){feedback=null;void refresh();}};
id('provider').onchange=()=>{feedback=null;renderProvider();void refresh();}; id('url').oninput=()=>{id('key').value='';keyHint();};
function payload(){return Object.fromEntries(['provider','url','chat','embedding','key'].map(k=>[k,id(k).value]));}
id('test').onclick=()=>act('test',payload());
id('profile').onsubmit=async event=>{
  event.preventDefault();
  if (id('provider').value==='managed') {if(await act('start')) tab(false);return;}
  if(await act('external',payload())){
    id('key').value='';settings=await call('modelForm');keyHint();tab(false);await act('desktop');
  }
};
(async()=>{
  settings=await call('modelForm');
  for(const [value,preset] of Object.entries(settings.presets)) id('provider').add(new Option(preset.name,value));
  const savedProvider=settings.saved?.provider;
  id('provider').value=Object.hasOwn(settings.presets,savedProvider) ? savedProvider : 'managed';
  renderProvider();await refresh();setInterval(refresh,800);
})().catch(()=>{id('status').textContent='无法读取服务中心配置，请重新打开应用。';});
