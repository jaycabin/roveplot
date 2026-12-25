const { chromium } = require('/data/dsh/home/测试/node_modules/playwright-core');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const p=await b.newPage({viewport:{width:412,height:915},deviceScaleFactor:1});
 const errs=[]; p.on('pageerror',e=>{errs.push('PAGEERROR '+e.message); console.log('PAGEERROR',e.message);}); p.on('console',m=>{if(m.type()==='error'){errs.push(m.text()); console.log('CONSOLE',m.text());}});
 p.on('crash',()=>console.log('PAGE CRASHED'));
 await p.goto('file:///data/dsh/home/测试/roveplot/prototype/mobile/index.html');
 await p.waitForTimeout(900);
 await p.locator('[data-tab=trips]').click();
 await p.waitForTimeout(500);
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-trips-night-412.png'});
 await p.locator('.trip-row').first().click();
 await p.waitForTimeout(900);
 const out={};
 out.opened = await p.evaluate(()=>({open:window.__ROVEPLOT__.getState().replay.open, id:window.__ROVEPLOT__.getState().replay.tripId, title:document.getElementById('replayTitle').textContent, dur:document.getElementById('replayDur').textContent, ticks:document.querySelectorAll('.tl-tick').length}));
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-replay-night-412.png'});
 await p.locator('#replayPlay').click();
 await p.waitForTimeout(900);
 out.afterPlay = await p.evaluate(()=>({playing:window.__ROVEPLOT__.getState().replay.playing, time:+window.__ROVEPLOT__.getState().replay.time.toFixed(2), label:document.getElementById('replayEvent').textContent, speed:document.getElementById('replaySpeed').textContent, prog:document.getElementById('replayProgress').textContent}));
 // scrub to near obstacle via range
 await p.evaluate(()=>{const r=document.getElementById('replayRange'); r.value='13'; r.dispatchEvent(new Event('input',{bubbles:true}));});
 await p.waitForTimeout(400);
 out.afterScrub = await p.evaluate(()=>({playing:window.__ROVEPLOT__.getState().replay.playing, time:+window.__ROVEPLOT__.getState().replay.time.toFixed(2), event:document.getElementById('replayEvent').textContent, speed:document.getElementById('replaySpeed').textContent, prog:document.getElementById('replayProgress').textContent, thumb:document.getElementById('tlThumb').style.left}));
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-replay-scrub-night-412.png'});
 out.errors=errs;
 console.log(JSON.stringify(out,null,1));
 await b.close();
})();
