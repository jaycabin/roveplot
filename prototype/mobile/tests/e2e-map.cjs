const { chromium } = require('/data/dsh/home/测试/node_modules/playwright-core');
const fs = require('fs');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const p=await b.newPage({viewport:{width:412,height:915},isMobile:false,hasTouch:false,deviceScaleFactor:1});
 const errs=[]; p.on('pageerror',e=>{errs.push('PAGEERROR '+e.message); console.log('PAGEERROR',e.message);}); p.on('console',m=>{if(m.type()==='error'){errs.push(m.text()); console.log('CONSOLE',m.text());}});
 p.on('crash',()=>console.log('PAGE CRASHED'));
 await p.goto('file:///data/dsh/home/测试/roveplot/prototype/mobile/index.html');
 await p.waitForTimeout(1300);
 const out={};
 // 1. select mode + add + undo + add
 await p.locator('#modeSelect').click();
 await p.waitForTimeout(300);
 out.mode = await p.evaluate(()=>window.__ROVEPLOT__.getState().selectMode);
 const pt = await p.evaluate(()=>window.__ROVEPLOT__.mapPointToClient(12.3,7.2));
 console.log('tap pt', pt);
 await p.mouse.click(pt.x, pt.y);
 await p.waitForTimeout(500);
 out.afterAdd = await p.evaluate(()=>window.__ROVEPLOT__.getState().customWaypoints.length);
 const undoVisible = await p.locator('#undoPill').isVisible();
 await p.locator('#undoBtn').click();
 await p.waitForTimeout(350);
 out.afterUndo = await p.evaluate(()=>window.__ROVEPLOT__.getState().customWaypoints.length);
 await p.mouse.click(pt.x, pt.y);
 await p.waitForTimeout(400);
 out.afterAdd2 = await p.evaluate(()=>window.__ROVEPLOT__.getState().customWaypoints.length);
 out.summary = await p.evaluate(()=>({wp:document.getElementById('sumWp').textContent, dist:document.getElementById('sumDist').textContent, eta:document.getElementById('sumEta').textContent, meta:document.getElementById('sheetMeta').textContent, undoVisible:!document.getElementById('undoPill').hidden}));
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-select-night-412.png'});
 // back to browse view, then drag slide
 await p.locator('#modeBrowse').click();
 await p.waitForTimeout(250);
 const tb = await p.locator('#slideThumb').boundingBox();
 const tr = await p.locator('#slideTrack').boundingBox();
 console.log('slide boxes', tb, tr);
 await p.mouse.move(tb.x+tb.width/2, tb.y+tb.height/2);
 await p.mouse.down();
 for (let i=1;i<=12;i++) { await p.mouse.move(tb.x+tb.width/2 + (tr.width-30-24)*(i/12), tb.y+tb.height/2, {steps:2}); await p.waitForTimeout(20); }
 await p.mouse.up();
 await p.waitForTimeout(900);
 out.phaseAfterSlide = await p.evaluate(()=>window.__ROVEPLOT__.getPhase());
 // wait for obstacle
 try { await p.waitForFunction(()=>{const s=window.__ROVEPLOT__ && window.__ROVEPLOT__.getState().sim; return s && s.events.some(e=>e.kind==='obstacle_detected');}, {timeout:12000}); } catch(e){ console.log('obstacle wait failed', e.message); }
 await p.waitForTimeout(400);
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-avoid-night-412.png'});
 out.atObstacle = await p.evaluate(()=>{const d=window.__ROVEPLOT__.getState(); return {phase:d.phase, simPhase:d.sim&&d.sim.phase, events:d.sim?d.sim.events.map(e=>e.kind):[], title:document.getElementById('sheetTitle').textContent, meta:document.getElementById('sheetMeta').textContent};});
 // wait for arrival
 try { await p.waitForFunction(()=>window.__ROVEPLOT__.getPhase()==='arrived', {timeout:26000}); } catch(e){ console.log('arrival wait failed', e.message); }
 await p.waitForTimeout(700);
 out.arrived = await p.evaluate(()=>{const d=window.__ROVEPLOT__.getState(); const q=id=>document.getElementById(id).textContent; return {phase:d.phase, dist:q('arriveDist'), time:q('arriveTime'), avoid:q('arriveAvoid'), added:q('arriveAdded'), events:q('arrivedEvents')||'', tripCount:d.tripCount, trips:window.__ROVEPLOT__.getTrips().map(t=>t.id), title:q('sheetTitle'), meta:q('sheetMeta')};});
 out.avoidAdded = await p.evaluate(()=>window.__ROVEPLOT__.getState().addedMeters);
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-arrived-night-412.png'});
 out.errors = errs;
 console.log(JSON.stringify(out,null,1));
 await b.close();
})();
