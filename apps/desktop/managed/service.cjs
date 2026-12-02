const path = require('node:path');
const fs = require('node:fs/promises');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const exec = promisify(execFile);

const ports = { console: 4187, existing: 4188, engine: 8775, models: 11445 };
const url = (name) => 'http://127.0.0.1:' + ports[name];
const models = [
  ['qwen2.5:7b', '845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e'],
  ['qwen3-embedding:0.6b', 'ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d'],
];

function createManager(app, notify) {
  const root = path.join(app.getPath('userData'), 'managed');
  const runtime = path.join(root, 'runtime-v1');
  const domain = 'gui/' + process.getuid();
  const label = (part) => 'local.graphiti.console.managed.' + part;
  const agentFile = (part) => path.join(app.getPath('home'), 'Library/LaunchAgents', label(part) + '.plist');
  const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../dist');
  const data = path.join(root, 'console');
  let work;
  let activeMode;
  let download;

  function checkAppLocation() {
    if (app.isPackaged && (/^\/Volumes\//.test(process.execPath) || process.execPath.includes('/AppTranslocation/')))
      throw Error('请先将应用拖到「应用程序」，推出磁盘映像，再打开安装。');
  }

  async function startConsole(part, directory, endpoint, defaults) {
    await fs.mkdir(directory, {recursive:true, mode:0o700});
    try {
      await fs.writeFile(path.join(directory,'settings.json'), JSON.stringify({
        mode:'live', groupId:'main', mcpUrl:endpoint, ...defaults
      }), {flag:'wx',mode:0o600});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    notify('正在启动控制台服务');
    await ensureAgent(part,[process.execPath,path.join(resources,'service.mjs')], {
      ELECTRON_RUN_AS_NODE:'1', GRAPHITI_UI_STATIC:app.isPackaged ? path.join(resources,'web') : path.join(__dirname,'../../web/dist'),
      GRAPHITI_UI_DATA:directory, GRAPHITI_UI_PORT:String(ports[part])
    }, '/api/health', health => health.ok && health.service === 'graphiti-ui');
    return url(part);
  }

  async function attachExisting() {
    checkAppLocation();
    await fs.mkdir(root,{recursive:true,mode:0o700});
    return startConsole('existing',path.join(app.getPath('userData'),'data'),'http://127.0.0.1:8765/mcp',{});
  }
  async function pid(part) {
    try {
      const {stdout} = await exec('/bin/launchctl', ['print', domain + '/' + label(part)]);
      return Number(stdout.match(/^\s*pid = (\d+)$/m)?.[1]) || 0;
    } catch { return 0; }
  }
  async function listener(part) {
    try {
      const {stdout} = await exec('/usr/sbin/lsof', ['-nP', '-a', '-iTCP:' + ports[part], '-sTCP:LISTEN', '-Fp']);
      return Number(stdout.match(/^p(\d+)/m)?.[1]) || 0;
    } catch (e) { if (e.code === 1 && !e.stderr) return 0; throw e; }
  }
  async function ensureAgent(part, args, env, endpoint, validate) {
    const target = domain + '/' + label(part);
    const file = agentFile(part);
    const log = path.join(root, part + '.log');
    const owner = await pid(part);
    const bound = await listener(part);
    if (bound && bound !== owner) throw Error('端口 ' + ports[part] + ' 已由其他程序占用。');
    if (!owner) {
      const plist = {Label: label(part), ProgramArguments: args, WorkingDirectory:root,
        EnvironmentVariables: env, RunAtLoad:true, StandardOutPath: log, StandardErrorPath:log};
      await fs.mkdir(path.dirname(file), {recursive:true});
      const tmp = file + '.new';
      await fs.writeFile(tmp, JSON.stringify(plist), {mode:0o600});
      await exec('/usr/bin/plutil', ['-convert','xml1',tmp]);
      await fs.rename(tmp,file);
      try {await exec('/bin/launchctl',['print',target]);}
      catch {await exec('/bin/launchctl',['bootstrap',domain,file]);}
      if (!await pid(part)) await exec('/bin/launchctl',['kickstart',target]);
    }
    for (let i=0;i<90;i++) {
      try {
        const active = await pid(part);
        if (active && await listener(part) === active) {
          const r = await fetch(url(part)+endpoint,{signal:AbortSignal.timeout(1500)});
          if (r.ok && validate(await r.json())) return;
        }
      } catch {}
      await delay(700);
    }
    throw Error(part + ' 启动未完成。请查看服务日志。');
  }
  async function install() {
    checkAppLocation();
    await fs.mkdir(root,{recursive:true,mode:0o700});
    notify('正在准备独立运行时');
    try {await fs.access(path.join(runtime,'python/bin/python3'));}
    catch {
      const staging = await fs.mkdtemp(path.join(root,'unpack-'));
      try {await exec('/usr/bin/tar',['xzf',path.join(resources,'runtime.tgz'),'-C',staging]); await fs.rename(staging,runtime);}
      finally {await fs.rm(staging,{recursive:true,force:true});}
    }
    notify('启动本地模型服务');
    await ensureAgent('models',[path.join(runtime,'ollama/ollama'),'serve'],
      {OLLAMA_HOST:'127.0.0.1:'+ports.models,OLLAMA_MODELS:path.join(root,'models'),OLLAMA_NO_CLOUD:'1',OLLAMA_CONTEXT_LENGTH:'8192'},'/api/tags',j=>Array.isArray(j.models));
    for (const [name, digest] of models) {
      const installed = async () => {
        const response = await fetch(url('models') + '/api/tags', {signal:AbortSignal.timeout(5000)});
        return (await response.json()).models.some(model => model.name === name && model.digest === digest);
      };
      if (await installed()) continue;
      const space = await fs.statfs(root);
      const minimum = name === models[0][0] ? 5_800_000_000 : 750_000_000;
      if (space.bavail * space.bsize < minimum) throw Error('模型下载空间不足，请释放磁盘空间后重试。');
      notify('下载并验证 ' + name);
      download = new AbortController();
      try {
        const response = await fetch(url('models') + '/api/pull', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({model:name,stream:true}), signal:download.signal
        });
        if (!response.ok) throw Error('模型下载失败，HTTP ' + response.status);
        let buffer = '';
        const decoder = new TextDecoder();
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, {stream:true});
          const lines = buffer.split('\n');
          buffer = lines.pop();
          for (const line of lines.filter(Boolean)) {
            const update = JSON.parse(line);
            if (update.error) throw Error(update.error);
            const percent = update.total ? ' ' + Math.floor(100 * (update.completed || 0) / update.total) + '%' : '';
            notify(name + ' · ' + update.status + percent);
          }
        }
      } catch (error) {
        if (download.signal.aborted) throw Error('模型下载已暂停，可点「安装并启动」继续。');
        throw error;
      } finally {
        download = undefined;
      }
      if (!await installed()) throw Error('模型标识未通过版本核对：' + name);
    }
    const providers={openai:{api_key:'ollama-local',api_url:url('models')+'/v1'}};
    const config=path.join(root,'engine.json');
    await fs.writeFile(config,JSON.stringify({server:{transport:'http',host:'127.0.0.1',port:ports.engine},
      llm:{provider:'openai',model:models[0][0],providers,temperature:0},
      embedder:{provider:'openai',model:models[1][0],dimensions:1024,providers},
      database:{provider:'relate',providers:{relate:{path:path.join(root,'memory.db')}}}}),{mode:0o600});
    notify('正在启动 Graphiti 引擎');
    await ensureAgent('engine',[path.join(runtime,'python/bin/python3'),path.join(runtime,'graphiti/mcp_server/main.py'),'--config',config],
      {PYTHONPATH:path.join(runtime,'site'),PYTHONNOUSERSITE:'1',PYTHONUNBUFFERED:'1',SEMAPHORE_LIMIT:'2',GRAPHITI_TELEMETRY_ENABLED:'false'}, '/health',j=>j.service==='graphiti-mcp');
    return startConsole('console', data, url('engine')+'/mcp', {
      modelLabel: models[0][0], embedderLabel: models[1][0], embeddingDimensions:'1024'
    });
  }
  return {root, get downloading() { return Boolean(download); }, pause() { download?.abort(); }, start(mode) {
    if (work && activeMode !== mode) throw Error('另一项服务操作正在执行。');
    if (!work) {
      activeMode = mode;
      work = (mode === 'existing' ? attachExisting() : install()).finally(() => { work = null; });
    }
    return work;
  }};
}
module.exports={createManager};
