const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const port=Number(process.argv[2]), dir=path.resolve('..',process.argv[3]),profile=path.join(dir,'profile')
fs.mkdirSync(profile,{recursive:true})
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
const header='.zw-phead [data-board-title]'
const input='.zw-phead input[type=text]'
await ev(`document.querySelector('${header}')?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`)
await sleep(250)
if(!await ev(`!!document.querySelector('${input}')`))throw Error('双击未进入改名')
await ev(`document.querySelector('${input}').select()`)
await send('Input.insertText',{text:'导演定稿'})
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
await sleep(800)
if(!await ev(`document.querySelector('${header}')?.textContent.includes('导演定稿')`))throw Error('名称未保存')
await ev(`document.querySelector('${header}').click()`)
await sleep(500)
await shot('boards')
if(!await ev(`!!document.querySelector('[data-board-search]')&&['新建','删除','重命名'].every(t=>document.body.innerText.includes(t))`))throw Error('菜单缺少入口')
await ev(`document.querySelector('[data-board-search]').focus()`)
await send('Input.insertText',{text:'导演定稿'})
await sleep(300)
if(!await ev(`document.querySelectorAll('[data-board-item]').length===1`))throw Error('搜索未生效')
console.log(await ev("document.body.innerText.slice(-300)"),errors)
if(errors.length)throw Error('runtime')
ws.close()
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{proc.kill();setTimeout(()=>process.exit(process.exitCode||0),500)})
