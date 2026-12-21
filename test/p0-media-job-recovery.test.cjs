const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const svc=n=>require('../electron/services/'+n+'.cjs')
test('恢复已物化图片不再POST，主动重生成可重新提交',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zw-job-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const provider={providerId:'custom',imageModel:'gpt-image-1',baseUrl:'http://127.0.0.1:17860/v1',apiKey:'test',apiProtocol:'openai'}
 const make=()=>svc('command-bus').createCommandBus({onCommandExecuted:()=>{},handlers:svc('command-handlers').createM2CommandHandlers({
 getInfiniteBoardsDir:()=>dir,getProjectsDir:()=>dir,getSessionsDir:()=>dir,getOutputBaseDir:()=>dir,getUserWorkflowsDir:()=>dir,getConfigPath:()=>path.join(dir,'cfg.json'),configStore:{loadRawConfig:()=>({})},getRuntimeProvider:()=>provider,resolveNodeProviderConfig:()=>provider,getFfmpegInfo:()=>({ok:false}),getMainWindow:()=>null,infiniteBoardRepo:svc('infinite-board-repo'),infiniteRunner:svc('infinite-runner'),projectStore:svc('project-store')})})
 const ctx={source:'agent',sessionId:'film'},boardId='film',nodeId='n1'
 await make().dispatch('infinite.addNode',{boardId,node:{id:nodeId,type:'image',data:{title:'角色',prompt:'白衣剑客'}}},ctx)
 let posts=0
 const fetchImpl=async(url,opts)=>{
 assert.equal(opts.method,'POST')
 posts++
 return Response.json({data:[{b64_json:fs.readFileSync(path.join(__dirname,'../build/icon.png')).toString('base64')}]})
 }
 const gen=forceNewSubmit=>make().dispatch('infinite.generateNode',{boardId,nodeId,count:1,model:provider.imageModel,modelProviderId:'custom',forceNewSubmit,fetchImpl},ctx)
 await gen(false)
 assert.equal(posts,1)
 const file=svc('infinite-board-repo').loadBoard(dir,boardId).nodes.find(n=>n.id===nodeId).data.imagePath
 assert.ok(fs.existsSync(file))
 await gen(false)
 assert.equal(posts,1,'恢复重复计费')
 const original=fs.readFileSync(file)
 fs.unlinkSync(file)
 await assert.rejects(gen(false),{code:'MEDIA_JOB_ARTIFACT_MISSING'})
 assert.equal(posts,1)
 await assert.rejects(gen(false),{code:'MEDIA_JOB_ARTIFACT_MISSING'})
 fs.writeFileSync(file,original)
 await gen(false)
 assert.equal(posts,1)
 await gen(true)
 assert.equal(posts,2)
})


