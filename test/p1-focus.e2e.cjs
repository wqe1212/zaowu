const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const port=Number(process.argv[2]), dir=path.resolve('..',process.argv[3]),profile=path.join(dir,'profile')
fs.mkdirSync(profile,{recursive:true})
const proc=spawn(path.resolve('node_modules/electron/dist/electron.exe'),['test/qa-focus.cjs','--inspect=127.0.0.1:'+(port+100), '--user-data-dir='+profile,'--remote-debugging-port='+port],{stdio:'ignore'})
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
if(process.argv[4]!=='restart'){
const inspect=(await (await fetch('http://127.0.0.1:'+(port+100)+'/json/list')).json())[0]
const main=new WebSocket(inspect.webSocketDebuggerUrl)
await new Promise((r,j)=>{main.onopen=r;main.onerror=j})
const reply=new Promise(r=>main.onmessage=({data})=>{const m=JSON.parse(data);if(m.id===1)r(m)})
main.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:"globalThis.qaStoryboard()",awaitPromise:true,returnByValue:true}}))
const result=await reply;main.close()
if(result.result?.exceptionDetails||result.error)throw Error(JSON.stringify(result).slice(0,750))
}
await sleep(2400)
await shot(process.argv[4]||'canvas')
const tag=await ev("Array.from(document.querySelectorAll('.zw-inf-agent-tag')).map(t=>[t.innerText,!!t.closest('.react-flow__viewport'),t.getBoundingClientRect().height])")
console.log(tag)
if(tag.length!==1||tag[0][1]||tag[0][2]<18)throw Error('focus missing or scaled');if(errors.length)throw Error('runtime')
ws.close()
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{proc.kill();setTimeout(()=>process.exit(process.exitCode||0),500)})

