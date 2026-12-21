const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const port=Number(process.argv[2]), dir=path.resolve('..',process.argv[3]),profile=path.join(dir,'profile')
fs.mkdirSync(profile,{recursive:true})
const boards=path.join(profile,'infinite-boards')
fs.mkdirSync(boards,{recursive:true})
fs.writeFileSync(path.join(boards,'default-board.board.json'),JSON.stringify({id:'default-board',title:'断线恢复',updatedAt:'2025-01-01T00:00:00Z',nodes:[{id:'stale',type:'image',position:{x:100,y:100},data:{title:'孤立节点',status:'running',isBusy:true,busyText:'生成推理中'}}],edges:[]}))
const proc=spawn(path.resolve('node_modules/electron/dist/electron.exe'),['.', '--user-data-dir='+profile,'--remote-debugging-port='+port],{stdio:'ignore'})
;(async()=>{
let page
for(let i=0;i<80&&!page;i++){
 await sleep(400)
 try{page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'&&p.url.includes('dist/index.html'))}catch{}
}
if(!page)throw Error('No desktop renderer')
const ws=new WebSocket(page.webSocketDebuggerUrl),pending=new Map(),errors=[]
await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
let id=0
ws.onmessage=({data})=>{let m=JSON.parse(data);if(m.id)pending.get(m.id)(m);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text)}
const send=(method,params={})=>new Promise((r,j)=>{pending.set(++id,m=>{pending.delete(m.id);m.error?j(Error(m.error.message)):r(m.result)});ws.send(JSON.stringify({id,method,params}))})
const ev=async expression=>{let m=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description);return m.result.value}
const shot=async n=>fs.writeFileSync(path.join(dir,n+'.png'),Buffer.from((await send('Page.captureScreenshot')).data,'base64'))
await send('Runtime.enable')
await sleep(2400)
console.log(await ev('document.body.innerText.slice(0,240)'))
await shot('home')
console.log(await ev(`Array.from(document.querySelectorAll('button')).filter(b=>/无限画布/.test(b.innerText+b.title)).map(b=>[b.title,b.innerText])`))
await ev(`Array.from(document.querySelectorAll('button')).find(b=>/无限画布/.test(b.innerText+b.title))?.click()`)
await sleep(1400)
await shot('canvas')
console.log(await ev("document.body.innerText.slice(-300)"),errors)
const body=await ev('document.body.innerText');if(!body.includes('孤立节点')||body.includes('生成推理中')||!/(待核实|已中断|可恢复|已暂停)/.test(body))throw Error('stale running card after restart');if(errors.length)throw Error('runtime')
ws.close()
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{proc.kill();setTimeout(()=>process.exit(process.exitCode||0),500)})
