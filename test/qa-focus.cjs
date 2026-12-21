const path=require('node:path')
const svc=n=>require(path.resolve('electron/services',n+'.cjs'))
const {ipcMain}=require('electron')
const command=svc('command-bus'),create=command.createCommandBus
let bus
command.createCommandBus=opts=>(bus=create(opts))
globalThis.qaStoryboard=async()=>{
 const cards=Array.from({length:25},(_,i)=>({id:'shot_'+i,type:'image',title:'武侠分镜 '+i}))
 const connections=[]
 for(let gap=1;connections.length<57;gap++)for(let i=gap;i<25&&connections.length<57;i++)connections.push({source:cards[i-gap].id,target:cards[i].id})
 const args={boardId:'default-board',boardTitle:'青梅渡',resetBoard:true,batchId:'e2e',cards,connections}
 return svc('agent-tools').createAgentToolExecutor({commandBus:bus,onAgentEvent:()=>{}}).runSingleTool({toolName:'infinite_add_node',sessionId:'film',args:{boardId:'default-board',nodeType:'image',title:'林风定妆',prompt:'白衣'},outDir:require('electron').app.getPath('userData')})
}
require(path.resolve('electron/main.cjs'))

