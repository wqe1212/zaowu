const {app,BrowserWindow,ipcMain}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const svc=n=>require('../electron/services/'+n+'.cjs')
const dir=fs.mkdtempSync(path.join(process.cwd(),'resume-'))
app.setPath('userData',dir)
app.whenReady().then(async()=>{
 const events=[],calls=[],answers=[]
 const make=()=>svc('agent-orchestrator').createAgentOrchestrator({
 getProviderConfig:()=>({providerId:'gemini',providerType:'acp',apiProtocol:'acp',binaryPath:'fixture',llmModel:'gemini-acp-mock'}),
 getOutputBaseDir:()=>dir,getUserWorkflowsDir:()=>dir,getExtensionsDir:()=>dir,
 getUiPrefs:()=>({agentPrefs:{permissionMode:'allow_all',chatMode:'agent'}}),
 onAgentEvent:e=>events.push(e),commandBus:bus})
 const handlers=svc('command-handlers').createM2CommandHandlers({getInfiniteBoardsDir:()=>dir,getProjectsDir:()=>dir,getSessionsDir:()=>dir,getUserWorkflowsDir:()=>dir,infiniteBoardRepo:svc('infinite-board-repo'),projectStore:svc('project-store'),onProjectsChanged:()=>{}})
 const bus=svc('command-bus').createCommandBus({handlers,onCommandExecuted:()=>{}})
 let started
 const ready=new Promise(r=>started=r)
 svc('acp-client').runAcpPrompt=async opts=>{
 calls.push(JSON.stringify([opts.systemPrompt,opts.messages,opts.userPrompt]))
 if(calls.length===1){
 await opts.executeTool('publish_plan_steps',{title:'穿越拍摄',steps:[{title:'角色定妆'},{title:'分镜拍摄'}]})
 started()
 await new Promise((_,reject)=>opts.abortSignal.addEventListener('abort',()=>reject(new Error('AbortError')),{once:true}))
 }
 return {content:'已续拍',reasoning:'',usedMcpTools:true,executedMcpTools:[],acpToolEvents:[]}
 }
 let orch
 require('../electron/ipc/sessions.cjs').registerSessionsIpc({ipcMain,sessionStore:svc('session-store'),projectStore:svc('project-store'),getSessionsDir:()=>dir,getProjectsDir:()=>dir,commandBus:bus,agentOrchestrator:orch=make()})
 const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false}})
 await win.loadURL('about:blank')
 const invoke=(name,payload)=>win.webContents.executeJavaScript("require('electron').ipcRenderer.invoke('director:"+name+"',"+JSON.stringify(payload)+")")
 const payload={sessionId:'t1',chatSessionId:'film',projectId:'p',chatMode:'agent',userMessage:'已确认三分钟武侠穿越短剧《青梅渡》，音频后补'}
 const first=invoke('agentTurn',payload).catch(e=>e.message)
 await ready
 const steering=await invoke('steerTurn',{sessionId:'t1',message:'第三镜改为雨夜渡口'})
 assert.ok(steering.ok)
 const paused=await invoke('pauseTurn',{sessionId:'t1'})
 assert.equal(paused.ok,true)
 await first
 assert.ok(events.some(e=>e.type==='agent:paused'&&e.sessionId==='t1'))
 assert.ok(!events.some(e=>e.type==='agent:error'))
 await invoke('agentTurn',{...payload,sessionId:'t2',userMessage:'继续执行后续任务'})
 assert.ok(calls[1].includes('青梅渡')&&calls[1].includes('分镜拍摄'))
 assert.ok(calls[1].includes('第三镜改为雨夜渡口'))
 console.log('PAUSE_STEER_OK')
}).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1)})
