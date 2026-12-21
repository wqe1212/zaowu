const test=require('node:test'), assert=require('node:assert/strict')
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const svc=name=>require('../electron/services/'+name+'.cjs')
test('SB 真实工具经总线创建25卡57线，跨执行器幂等，非法引用整批拒绝',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zw-sb-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const boardId='sword', boardRepo=svc('infinite-board-repo')
 const run=args=>{
  const handlers=svc('command-handlers').createM2CommandHandlers({getInfiniteBoardsDir:()=>dir,getProjectsDir:()=>dir,getSessionsDir:()=>dir,getUserWorkflowsDir:()=>dir,infiniteBoardRepo:boardRepo,projectStore:svc('project-store'),onProjectsChanged:()=>{}})
  const commandBus=svc('command-bus').createCommandBus({handlers,onCommandExecuted:()=>{}})
  return svc('agent-tools').createAgentToolExecutor({commandBus,onAgentEvent:()=>{}}).runSingleTool({toolName:'infinite_build_storyboard',sessionId:'film',args,outDir:dir})
 }
 const cards=Array.from({length:25},(_,i)=>({id:'shot_'+i,type:'image',title:'镜头'+i}))
 const connections=[]
 for(let gap=1;connections.length<57;gap++)for(let i=gap;i<25&&connections.length<57;i++)connections.push({source:cards[i-gap].id,target:cards[i].id})
 const args={boardId,batchId:'batch1',cards,connections}
 await run(args)
 const read=()=>boardRepo.loadBoard(dir,boardId)
 const first=read()
 assert.equal(first.nodes.length,25)
 assert.deepEqual(first.edges.map(e=>e.source+'>'+e.target).sort(),connections.map(e=>e.source+'>'+e.target).sort())
 await run(args)
 assert.deepEqual(read(),first)
 const bad={boardId,batchId:'bad',cards:[{id:'extra',type:'image'}],connections:[{source:'extra',target:'missing'}]}
 const result=await run(bad).catch(e=>({ok:false,error:e.message}))
 assert.deepEqual(read(),first)
 assert.match(JSON.stringify(result),/error|invalid|失败|不存在|无效|引用|拒绝/i)
})
