#!/usr/bin/env node
/* 巡野原型截图与冒烟工具（本机使用）。
 * 用法：
 *   node roveplot/tools/shot.cjs --url file:///.../prototype/mobile/index.html --out roveplot/shots/mobile.png --w 412 --h 915 --mobile
 * 参数：--w --h --dpr --wait --full --mobile --js "..." --no-console
 * 输出：截图 + 控制台错误与页面异常；有错误时退出码 1。
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('/data/dsh/home/测试/node_modules/playwright-core');

function parseArgs(argv) {
  const out = { w: 1440, h: 900, dpr: 1, wait: 1200, full: false, mobile: false, quiet: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--w') out.w = Number(argv[++i]);
    else if (a === '--h') out.h = Number(argv[++i]);
    else if (a === '--dpr') out.dpr = Number(argv[++i]);
    else if (a === '--wait') out.wait = Number(argv[++i]);
    else if (a === '--full') out.full = true;
    else if (a === '--mobile') out.mobile = true;
    else if (a === '--js') out.js = argv[++i];
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0] + '*/'); process.exit(0); }
  }
  return out;
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = '/data/dsh/home/.cache/ms-playwright';
  const candidates = [];
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base)) {
      if (d.startsWith('chromium_headless_shell-')) {
        const p = path.join(base, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
        if (fs.existsSync(p)) candidates.push(p);
      }
    }
  }
  candidates.push('/data/dsh/home/.local/bin/taste-chrome');
  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable');
  return candidates.find((p) => fs.existsSync(p));
}

function chromeEnv(exe) {
  // 本机的 headless_shell 依赖 taste-skill 自带 sysroot 里的 glib 等库；
  // 直接启动会报 libglib-2.0.so.0 缺失，所以给它同样的库路径与 fontconfig。
  if (!/chrome-headless-shell/.test(exe)) return process.env;
  const SYS = '/data/dsh/home/.cache/chrome-sysroot';
  const ld = [SYS + '/usr/lib/x86_64-linux-gnu', SYS + '/lib/x86_64-linux-gnu', SYS + '/usr/lib', SYS + '/lib', process.env.LD_LIBRARY_PATH || ''].join(':');
  return Object.assign({}, process.env, { LD_LIBRARY_PATH: ld, FONTCONFIG_FILE: '/data/dsh/home/.cache/arg-fonts/fonts.conf' });
}

(async () => {
  const args = parseArgs(process.argv);
  if (!args.url || !args.out) { console.error('缺少 --url 或 --out'); process.exit(2); }
  const chrome = findChrome();
  if (!chrome) { console.error('未找到 Chrome/Chromium headless，请设置 CHROME_PATH'); process.exit(2); }
  const url = args.url.startsWith('http') || args.url.startsWith('file:') ? args.url : pathToFileURL(path.resolve(args.url)).href;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, env: chromeEnv(chrome), args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'] });
  const context = await browser.newContext({
    viewport: { width: args.w, height: args.h },
    deviceScaleFactor: args.dpr,
    isMobile: args.mobile,
    hasTouch: args.mobile,
    locale: 'zh-CN',
    colorScheme: 'dark',
    reducedMotion: 'no-preference'
  });
  const page = await context.newPage();
  const errors = [];
  const messages = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') { errors.push(msg.text()); }
    if (!args.quiet) messages.push(msg.type() + ': ' + msg.text());
  });
  page.on('pageerror', (err) => errors.push('PAGEERROR ' + err.message));
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  if (args.js) await page.evaluate(args.js);
  await page.waitForTimeout(args.wait);
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  await page.screenshot({ path: path.resolve(args.out), fullPage: args.full, animations: 'disabled' });
  const info = await page.evaluate(() => ({
    title: document.title,
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
    vw: window.innerWidth,
    vh: window.innerHeight,
    canvases: [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight })),
    webgl: (() => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; } })()
  }));
  console.log(JSON.stringify({ ok: errors.length === 0, out: args.out, info, errors, console: args.quiet ? undefined : messages.slice(0, 20) }, null, 2));
  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
