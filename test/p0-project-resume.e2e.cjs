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
 svc('acp-client').runAcpPrompt=async opts=>{
 calls.push(JSON.stringify([opts.systemPrompt,opts.messages,opts.userPrompt]))
 if(calls.length===1){
 await opts.executeTool('publish_plan_steps',{title:'穿越拍摄',steps:[{title:'角色定妆'},{title:'分镜拍摄'}]})
 const result=await opts.executeTool('infinite_add_node',{boardId:'sword',nodeType:'image',title:'云鹤定妆',prompt:'白衣'})
 assert.equal(result.ok,true)
 }else if(calls.length<=4){
 answers.push(await opts.executeTool('ask_user_choices',{questions:[{id:'audio',question:'是否重新制作并配置音频？',options:['是','否']}]}))
 }
 return {content:'已记录',reasoning:'',usedMcpTools:true,executedMcpTools:[],acpToolEvents:[]}
 }
 let orch
 require('../electron/ipc/sessions.cjs').registerSessionsIpc({ipcMain,sessionStore:svc('session-store'),projectStore:svc('project-store'),getSessionsDir:()=>dir,getProjectsDir:()=>dir,commandBus:bus,agentOrchestrator:{runAgentTurn:p=>orch.runAgentTurn(p)}})
 const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false}})
 await win.loadURL('about:blank')
 for(let i=0;i<5;i++){
 orch=make()
 const payload={sessionId:'turn'+i,chatSessionId:i===4?'other':'film',projectId:'p',chatMode:'agent',userMessage:i?'继续执行后续任务':'已确认三分钟武侠穿越短剧《青梅渡》，白衣云鹤，音频后补，直接执行'}
 const watchdog=setInterval(()=>{for(const e of events.filter(e=>e.type==='agent-ask-choices'))orch.respondInteraction({chatId:e.chatId,interactionId:e.interactionId,payload:{cancelled:true}})},100)
 try{await win.webContents.executeJavaScript("require('electron').ipcRenderer.invoke('director:agentTurn',"+JSON.stringify(payload)+")")}finally{clearInterval(watchdog)}
 }
 assert.equal(calls.length,5)
 for(const s of calls.slice(1,4))for(const token of ['青梅渡','云鹤定妆','音频后补','allow_all','分镜拍摄'])assert.ok(s.includes(token),'丢失 '+token)
 assert.equal(events.filter(e=>e.type==='agent-ask-choices').length,0)
 assert.ok(!calls[4].includes('青梅渡'))
 console.log('RESUME_OK')
}).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1)})
