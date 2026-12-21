const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {runAcpPrompt}=require('../electron/services/acp-client.cjs')
test('ACP 默认活跃请求超过模拟一小时仍完成',{timeout:30000},async t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'zw-acp-'))
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:10}))
 const file=path.join(cwd,'agent.cjs')
 fs.writeFileSync(file,`
 const send=obj=>console.log(JSON.stringify({jsonrpc:'2.0',...obj}))
 require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method}=JSON.parse(line)
 if(method==='session/prompt'){
 let i=0
 const timer=setInterval(()=>{
 send({method:'session/update',params:{sessionId:'film',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'拍摄'}}}})
 if(++i===80){clearInterval(timer);send({id,result:{stopReason:'end_turn'}})}
 },50)
 }else send({id,result:method==='initialize'?{protocolVersion:1,agentCapabilities:{mcpCapabilities:{http:true}}}:{sessionId:'film',configOptions:[]}})
 })`)
 const timer=global.setTimeout
 // 只压缩分钟级超时，子进程每50ms对应50秒活动。
 global.setTimeout=(fn,ms,...args)=>timer(fn,ms>=120000?ms/1000:ms,...args)
 t.after(()=>{global.setTimeout=timer})
 const result=await runAcpPrompt({binaryPath:process.execPath,args:[file],cwd:os.tmpdir(),userPrompt:'持续拍摄',tools:[],promptIdleTimeoutMs:600000,usePool:false})
 assert.equal(result.cleanText,'拍摄'.repeat(80))
})
