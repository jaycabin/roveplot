// Run client handlers against the real simulator with a stub canvas (Node 18+).
const {spawn}=require('node:child_process'),fs=require('node:fs'),vm=require('node:vm')
const car=spawn('python3',['pilot.py'],{stdio:['ignore','pipe','inherit']})
const elements={},document={getElementById(id){return elements[id]??={
 value:0,style:{},clientWidth:358,clientHeight:382,
 getContext:()=>new Proxy({},{get:()=>()=>{}})
}}}
const env=vm.createContext({document,window:{},setTimeout,setInterval,fetch:(url,o)=>fetch('http://127.0.0.1:8091'+url,o)})
process.on('exit',()=>car.kill())
function finish(code){car.kill();process.exit(code)}
setTimeout(()=>finish(1),10000)
car.stdout.once('data',async data=>{
 vm.runInContext(fs.readFileSync('index.html','utf8').split('<script>')[1].split('</script>')[0],env)
 document.getElementById("code");document.getElementById("info")
 elements.code.value=data.toString().trim().split(' ').pop()
 elements.link.onclick()
 while(!elements.info.textContent)await new Promise(r=>setTimeout(r,50))
 elements.view.onclick()
 elements.map.onclick({offsetX:90,offsetY:260})
 await elements.plan.onclick()
 await elements.go.onclick()
 const check=setInterval(()=>{
   if(elements.info.textContent.includes('已到达')){
     console.log(elements.info.textContent)
     clearInterval(check);finish(0)
   }
 },100)
})
