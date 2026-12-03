const path = require('node:path');
const fs = require('node:fs/promises');
const {execFile, spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {presets, normalize, fingerprint, probe} = require('./providers.cjs');
const {promisify} = require('node:util');
const {setTimeout: delay} = require('node:timers/promises');
const exec = promisify(execFile);

const ports = { console: 4187, existing: 4188, engine: 8775, models: 11445, external: 4189, providerEngine: 8785 };
const url = (name) => 'http://127.0.0.1:' + ports[name];
const {installModel, releases} = require('./models.cjs');
const modelNames = releases.map(model => model.repo + ':' + model.tag);

function createManager(app, notify) {
  const root = path.join(app.getPath('userData'), 'managed');
  const runtime = path.join(root, 'runtime-v2');
  const domain = 'gui/' + process.getuid();
  const label = (part) => 'local.graphiti.console.managed.' + part;
  const agentFile = (part) => path.join(app.getPath('home'), 'Library/LaunchAgents', label(part) + '.plist');
  const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../dist');
  const data = path.join(root, 'console');
  const python = path.join(runtime,'python/bin/python3');
  const keyHelper = app.isPackaged ? path.join(resources,'model-engine.py') : path.join(__dirname,'model-engine.py');
  const profileFile = path.join(root,'active-provider.json');
  const lastModeFile = path.join(root,'last-console.json');
  let work;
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
    await currentConsole(part);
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
    let owner = await pid(part);
    const bound = await listener(part);
    if (bound && bound !== owner) throw Error('端口 ' + ports[part] + ' 已由其他程序占用。');
    let registered = true;
    try {await exec('/bin/launchctl',['print',target]);} catch {registered=false;}
    if (registered) {
      let installed;
      try {
        const {stdout}=await exec('/usr/bin/plutil',['-convert','json','-o','-',file]);
        installed=JSON.parse(stdout);
      } catch {}
      const matches = installed && JSON.stringify(installed.ProgramArguments)===JSON.stringify(args)
        && Object.keys(installed.EnvironmentVariables||{}).length===Object.keys(env).length
        && Object.entries(env).every(([key,value])=>installed.EnvironmentVariables?.[key]===value);
      if (!matches) {
        await exec('/bin/launchctl',['bootout',target]);
        for (let i=0;i<60 && await listener(part);i++) await delay(100);
        owner=0;
      }
    }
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
  async function prepareRuntime() {
    checkAppLocation();
    await fs.mkdir(root,{recursive:true,mode:0o700});
    notify('正在准备独立运行时');
    try {await fs.access(path.join(runtime,'python/bin/python3'));}
    catch {
      const staging = await fs.mkdtemp(path.join(root,'unpack-'));
      try {await exec('/usr/bin/tar',['xzf',path.join(resources,'runtime.tgz'),'-C',staging]); await fs.rename(staging,runtime);}
      finally {await fs.rm(staging,{recursive:true,force:true});}
    }
  }

  async function install() {
    await prepareRuntime();
    notify('启动本地模型服务');
    await ensureAgent('models',[path.join(runtime,'ollama/ollama'),'serve'],
      {OLLAMA_HOST:'127.0.0.1:'+ports.models,OLLAMA_MODELS:path.join(root,'models'),OLLAMA_NO_CLOUD:'1',OLLAMA_CONTEXT_LENGTH:'8192'},'/api/tags',j=>Array.isArray(j.models));
    for (const release of releases) {
      const name = release.repo + ':' + release.tag;
      const digest = release.digest;
      const installed = async () => {
        const response = await fetch(url('models') + '/api/tags', {signal:AbortSignal.timeout(5000)});
        return (await response.json()).models.some(model => model.name === name && model.digest === digest);
      };
      if (await installed()) continue;
      notify('下载并验证 ' + name);
      download = new AbortController();
      try {
        await installModel(path.join(root, 'models'), release, download.signal, percent => {
          notify(name + ' · 下载并校验 ' + percent + '%');
        });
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
      llm:{provider:'openai',model:modelNames[0],providers,temperature:0},
      embedder:{provider:'openai',model:modelNames[1],dimensions:1024,providers},
      database:{provider:'relate',providers:{relate:{path:path.join(root,'memory.db')}}}}),{mode:0o600});
    notify('正在启动 Graphiti 引擎');
    await ensureAgent('engine',[path.join(runtime,'python/bin/python3'),path.join(runtime,'graphiti/mcp_server/main.py'),'--config',config],
      {PYTHONPATH:path.join(runtime,'site'),PYTHONNOUSERSITE:'1',PYTHONUNBUFFERED:'1',SEMAPHORE_LIMIT:'2',GRAPHITI_TELEMETRY_ENABLED:'false'}, '/health',j=>j.service==='graphiti-mcp');
    return startConsole('console', data, url('engine')+'/mcp', {
      modelLabel: modelNames[0], embedderLabel: modelNames[1], embeddingDimensions:'1024'
    });
  }
  async function readJson(file) {
    try {return JSON.parse(await fs.readFile(file,'utf8'));}
    catch (error) {if (error.code === 'ENOENT') return null; throw error;}
  }
  async function writeJson(file, value) {
    const tmp = file + '.' + randomUUID();
    await fs.writeFile(tmp, JSON.stringify(value), {mode:0o600});
    await fs.rename(tmp,file);
  }

  async function keyAction(action, account, key='') {
    return new Promise((resolve,reject) => {
      const child = spawn(python,[keyHelper,action,account],{stdio:['pipe','pipe','ignore']});
      let value = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {value += chunk;});
      child.stdin.on('error',()=>{});
      child.on('error',()=>reject(Error('模型钥匙串助手未能启动。')));
      child.on('close',code=>code === 0 ? resolve(value) : reject(Error('无法访问 macOS 钥匙串，请解锁或重新填写 API Key。')));
      child.stdin.end(key);
    });
  }

  async function stopExternal() {
    for (const part of ['external','providerEngine']) {
      const target=domain + '/' + label(part);
      try {await exec('/bin/launchctl',['print',target]);} catch {continue;}
      await exec('/bin/launchctl',['bootout',target]);
      for (let i=0; i<60 && await listener(part); i++) await delay(100);
    }
  }

  async function runExternal(active) {
    const {profile,dimensions,account} = active;
    const dir = path.join(root,'providers',fingerprint(profile.url,profile.embedding,dimensions));
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const config = path.join(dir,'engine.json');
    const providers = {openai:{api_key:'${GRAPHITI_MODEL_API_KEY}',api_url:profile.url}};
    await writeJson(config,{server:{transport:'http',host:'127.0.0.1',port:ports.providerEngine},
      llm:{provider:'openai',model:profile.chat,providers,temperature:0,structured_output_mode:profile.provider==='bailian'?'json_object':'json_schema'},
      embedder:{provider:'openai',model:profile.embedding,dimensions,providers},
      database:{provider:'relate',providers:{relate:{path:path.join(dir,'memory.db')}}}});
    notify('正在启动使用所选模型的 Graphiti 引擎');
    await ensureAgent('providerEngine',[python,keyHelper,'run',account||'-',path.join(runtime,'graphiti/mcp_server/main.py'),'--config',config],
      {PYTHONPATH:path.join(runtime,'site'),PYTHONNOUSERSITE:'1',PYTHONUNBUFFERED:'1',SEMAPHORE_LIMIT:'2',GRAPHITI_TELEMETRY_ENABLED:'false',
        ...(profile.provider==='bailian'?{GRAPHITI_EMBED_BATCH_SIZE:'10'}:{})},
      '/health',j=>j.service==='graphiti-mcp');
    const directory = path.join(dir,'console');
    const labels = {modelLabel:profile.chat,embedderLabel:profile.embedding,embeddingDimensions:String(dimensions)};
    const saved = await readJson(path.join(directory,'settings.json'));
    if (saved) await writeJson(path.join(directory,'settings.json'),{...saved,...labels});
    return startConsole('external',directory,url('providerEngine')+'/mcp',labels);
  }

  async function external(input, apply) {
    const profile = normalize(input);
    const previous = await readJson(profileFile);
    const matching = previous?.profile.url === profile.url && previous.profile.provider === profile.provider;
    let key = input.key || '';
    if (typeof key !== 'string' || /[\s\x00-\x1f]/.test(key) || key.length>4096) throw Error('请检查 API Key 的格式。');
    if (!key && matching && previous.account) {
      await prepareRuntime();
      key = await keyAction('get',previous.account);
    }
    notify('正在测试抽取和向量模型');
    const dimensions = await probe(profile,key);
    if (!apply) return {dimensions};
    await prepareRuntime();
    const account = key ? (matching && !input.key ? previous.account : randomUUID()) : null;
    if (account && account !== previous?.account) await keyAction('put',account,key);
    const next = {profile,dimensions,account};
    const changed = JSON.stringify(next) !== JSON.stringify(previous);
    try {
      if (changed) await stopExternal();
      const result = await runExternal(next);
      await writeJson(profileFile,next);
      if (previous?.account && previous.account !== account) await keyAction('delete',previous.account).catch(()=>{});
      return result;
    } catch (error) {
      if (changed) {
        await stopExternal();
        if (previous) await runExternal(previous);
        else for (const part of ['providerEngine','external']) await fs.rm(agentFile(part),{force:true});
        if (account && account !== previous?.account) await keyAction('delete',account).catch(()=>{});
      }
      throw error;
    }
  }

  async function modelForm() {
    const saved = await readJson(profileFile);
    return {presets, saved:saved ? {...saved.profile,hasKey:Boolean(saved.account), dimensions:saved.dimensions} : null};
  }
  async function currentConsole(part) {
    const health = async () => {
      const r = await fetch(url(part) + '/api/health', {signal:AbortSignal.timeout(1500)});
      return r.ok ? r.json() : null;
    };
    const info = await health();
    if (info?.service !== 'graphiti-ui') throw Error('工作台服务未就绪');
    if (info.agentRoster === 4) return;
    const {stdout} = await exec('/usr/bin/plutil', ['-convert','json','-o','-',agentFile(part)]);
    const args = JSON.parse(stdout).ProgramArguments;
    if (args?.[0] !== process.execPath || args?.[1] !== path.join(resources,'service.mjs') ||
        !await pid(part) || await pid(part) !== await listener(part)) throw Error('请从原安装位置更新工作台服务');
    notify('正在更新工作台服务');
    await exec('/bin/launchctl', ['kickstart','-k',domain + '/' + label(part)]);
    for (let i = 0; i < 40; i++) {
      if ((await health().catch(() => null))?.agentRoster === 4) return;
      await delay(250);
    }
    throw Error('工作台更新未完成，请检查服务日志');
  }
  async function restore() {
    const last = await readJson(lastModeFile);
    const modes = ['existing','console','external'].includes(last) ? [last] : ['existing','console','external'];
    for (const part of modes) {
      const owner = await pid(part);
      if (owner && await listener(part) === owner) {
        await currentConsole(part);
        return {endpoint:url(part),part};
      }
    }
  }
  async function start(mode, input) {
    if (work) throw Error('另一项服务操作正在执行。');
    const part = mode === 'existing' ? 'existing' : mode === 'external' ? 'external' : 'console';
    work = (async () => {
      if (mode === 'test') return external(input,false);
      const result = await (mode === 'existing' ? attachExisting() : mode === 'external' ? external(input,true) : install());
      await writeJson(lastModeFile,part);
      return result;
    })();
    try {return await work;} finally {work=null;}
  }
  return {root, modelForm, restore, start, get downloading() {return Boolean(download);}, pause() {download?.abort();}};
}
module.exports={createManager};
