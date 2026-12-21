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
 if(calls.length<=3)answers.push(await opts.executeTool('publish_plan_steps',{title:'重新制作',steps:[{title:'回到立项'}]}))
 return {content:'已记录',reasoning:'',usedMcpTools:true,executedMcpTools:[],acpToolEvents:[]}
 }
 let orch
 const cards=Array.from({length:41},(_,i)=>({id:'key'+i,type:'image',data:{title:'青梅古渡分镜'+i,status:i<17?'done':i<19?'running':'idle'}}))
 const boards=svc('infinite-board-repo')
 boards.saveBoard(dir,{id:'legacy41',title:'主视觉创作无限画布',nodes:cards,edges:[]})
 boards.saveBoard(dir,{id:'secret',title:'其他项目不可见',nodes:[],edges:[]})
 svc('session-store').saveSession(dir,{id:'film',projectId:'p',chatMode:'agent',messages:[
 {role:'user',text:'拍摄三分钟短剧青梅渡，音频后补'},
 {role:'assistant',text:'已完成角色',planSteps:{title:'拍摄',steps:[{title:'角色定妆',status:'done'},{title:'分镜拍摄',status:'pending'}]},toolSteps:cards.slice(0,4).map(n=>({toolName:'infinite_add_node',status:'done',summary:'已在无限画布新增卡片「'+n.data.title+'」'}))},
 {role:'user',text:'继续执行'},
 {role:'assistant',text:'',planSteps:{title:'重新立项',steps:[{title:'重新确认',status:'cancelled'}]}}
 ]})
  require('../electron/ipc/sessions.cjs').registerSessionsIpc({ipcMain,getInfiniteBoardsDir:()=>dir,infiniteBoardRepo:boards,getOutputBaseDir:()=>dir,sessionStore:svc('session-store'),projectStore:svc('project-store'),getSessionsDir:()=>dir,getProjectsDir:()=>dir,commandBus:bus,agentOrchestrator:{runAgentTurn:p=>orch.runAgentTurn(p)}})
 const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false}})
 await win.loadURL('about:blank')
 for(let i=1;i<5;i++){
 orch=make()
 const payload={sessionId:'turn'+i,chatSessionId:i===4?'other':'film',projectId:'p',chatMode:'agent',userMessage:i?'继续执行后续任务':'已确认三分钟武侠穿越短剧《青梅渡》，白衣云鹤，音频后补，直接执行'}
 const watchdog=setInterval(()=>{for(const e of events.filter(e=>e.type==='agent-ask-choices'))orch.respondInteraction({chatId:e.chatId,interactionId:e.interactionId,payload:{cancelled:true}})},100)
 try{await win.webContents.executeJavaScript("require('electron').ipcRenderer.invoke('director:agentTurn',"+JSON.stringify(payload)+")")}finally{clearInterval(watchdog)}
 }
 assert.equal(calls.length,4)
 for(const s of calls.slice(0,3))for(const token of ['青梅渡','legacy41','青梅古渡分镜40','音频后补','allow_all','分镜拍摄'])assert.ok(s.includes(token),'丢失 '+token)
 assert.equal(events.filter(e=>e.type==='agent-ask-choices').length,0)
 assert.ok(!calls[3].includes('青梅渡'))
 assert.ok(!calls.join('').includes('其他项目不可见'))
 assert.ok(answers.every(a=>a?.duplicateSkipped === true && a.reusedPlan.steps[0].status==='done'))
 console.log('LEGACY_OK')
}).then(()=>app.exit(0)).catch(e=>{console.error(e.stack);app.exit(1)})
