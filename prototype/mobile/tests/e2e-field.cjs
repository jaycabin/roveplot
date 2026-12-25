const { chromium } = require('/data/dsh/home/测试/node_modules/playwright-core');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const p=await b.newPage({viewport:{width:412,height:915},deviceScaleFactor:1});
 const errs=[]; p.on('pageerror',e=>{errs.push('PAGEERROR '+e.message); console.log('PAGEERROR',e.message);}); p.on('console',m=>{if(m.type()==='error'){errs.push(m.text()); console.log('CONSOLE',m.text());}});
 p.on('crash',()=>console.log('PAGE CRASHED'));
 await p.goto('file:///data/dsh/home/测试/roveplot/prototype/mobile/index.html');
 await p.waitForTimeout(900);
 await p.locator('[data-tab=field]').click();
 await p.waitForTimeout(900);
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-field-night-412.png'});
 const out={};
 // takeover hold 600ms+
 const tb=await p.locator('#takeoverBtn').boundingBox();
 await p.mouse.move(tb.x+tb.width/2, tb.y+tb.height/2);
 await p.mouse.down(); await p.waitForTimeout(780); await p.mouse.up();
 await p.waitForTimeout(300);
 out.takeover = await p.evaluate(()=>({active:window.__ROVEPLOT__.getState().controlActive, phase:window.__ROVEPLOT__.getPhase(), hint:document.getElementById('controlHint').textContent}));
 const pose0 = await p.evaluate(()=>window.__ROVEPLOT__.getRobotPose());
 // joystick drag up
 const jb=await p.locator('#joyPad').boundingBox();
 const cx=jb.x+jb.width/2, cy=jb.y+jb.height/2;
 await p.mouse.move(cx,cy); await p.mouse.down(); await p.mouse.move(cx, cy-36, {steps:5}); await p.waitForTimeout(650);
 out.joyDuring = await p.evaluate(()=>({target:document.getElementById('readoutTarget').textContent, steer:document.getElementById('readoutSteer').textContent, state:document.getElementById('readoutState').textContent}));
 await p.mouse.up(); await p.waitForTimeout(200);
 const pose1 = await p.evaluate(()=>window.__ROVEPLOT__.getRobotPose());
 out.joystickMoved = Math.hypot(pose1.x-pose0.x, pose1.y-pose0.y).toFixed(2);
 out.afterJoyUp = await p.evaluate(()=>({target:document.getElementById('readoutTarget').textContent, pose:window.__ROVEPLOT__.getRobotPose()}));
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-control-night-412.png'});
 // jog forward 500ms
 const jf=await p.locator('#jogFwd').boundingBox();
 await p.mouse.move(jf.x+jf.width/2, jf.y+jf.height/2);
 await p.mouse.down(); await p.waitForTimeout(520); await p.mouse.up();
 await p.waitForTimeout(180);
 const pose2 = await p.evaluate(()=>window.__ROVEPLOT__.getRobotPose());
 out.jogMoved = Math.hypot(pose2.x-pose1.x, pose2.y-pose1.y).toFixed(2);
 // speed 0.3
 await p.locator('.speed-opt[data-speed="0.3"]').click();
 await p.waitForTimeout(150);
 out.speed = await p.evaluate(()=>({state:window.__ROVEPLOT__.getState().speedLimit, limit:document.getElementById('readoutLimit').textContent, slider:document.getElementById('speedBubble').textContent}));
 // estop
 const eb=await p.locator('#estopBtn').boundingBox();
 await p.mouse.move(eb.x+eb.width/2, eb.y+eb.height/2); await p.mouse.down(); await p.mouse.up();
 await p.waitForTimeout(250);
 out.estop = await p.evaluate(()=>({active:window.__ROVEPLOT__.getState().estopActive, control:window.__ROVEPLOT__.getState().controlActive, phase:window.__ROVEPLOT__.getPhase(), chip:document.getElementById('controlState').textContent.trim(), note:document.getElementById('estopNote').textContent}));
 await p.screenshot({path:'/data/dsh/home/测试/roveplot/shots/mobile-estop-night-412.png'});
 await p.locator('#estopReleaseBtn').click();
 await p.waitForTimeout(250);
 out.released = await p.evaluate(()=>({active:window.__ROVEPLOT__.getState().estopActive, control:window.__ROVEPLOT__.getState().controlActive, phase:window.__ROVEPLOT__.getPhase(), chip:document.getElementById('controlState').textContent.trim()}));
 out.errors=errs;
 console.log(JSON.stringify(out,null,1));
 await b.close();
})();
