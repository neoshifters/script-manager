/* 阶段三端到端验证：真实 exe + 两个独立浏览器上下文。
 * 覆盖：同时改不同列、在线光标可见、断线期间改动、服务端重启后合并与持久化。
 * 仅本机使用，不进入交付物。
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const EXE = path.resolve(__dirname, '../script-manager.exe'); // 需先在项目根 go build -o script-manager.exe 生成
const DATA = path.resolve(__dirname, 'e2e-data');
const OUT = path.resolve(__dirname, 'screens');
const PORT = 18687;
const BASE = `http://127.0.0.1:${PORT}`;

let server = null;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(EXE, ['-addr', ':' + PORT, '-data', DATA, '-open=false'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    server = proc;
    let out = '';
    const onData = (d) => {
      out += d.toString();
      if (out.includes('已启动')) resolve(proc);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (d) => { out += d.toString(); });
    proc.on('exit', (code) => reject(new Error('服务提前退出 code=' + code + '\n' + out)));
    setTimeout(() => reject(new Error('服务启动超时\n' + out)), 10000);
  });
}

function stopServer() {
  return new Promise((resolve) => {
    if (!server) return resolve();
    const proc = server;
    server = null;
    proc.removeAllListeners('exit');
    proc.on('exit', () => resolve());
    proc.kill();
    setTimeout(resolve, 3000);
  });
}

async function waitHealth(ok = true) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok === ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('等待服务健康检查超时');
}

async function postJSON(url, body) {
  const r = await fetch(BASE + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
}

async function collabSnapshot() {
  const q = '?product=' + encodeURIComponent('测试产品') + '&script=' + encodeURIComponent('发布会脚本');
  const r = await fetch(BASE + '/api/collab' + q);
  return r.json();
}

async function waitText(page, sel, expected, timeout = 15000) {
  await page.waitForFunction(
    ([s, want]) => {
      const n = document.querySelector(s);
      return !!n && n.textContent.trim() === want;
    },
    [sel, expected],
    { timeout }
  );
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(DATA, { recursive: true });
  await startServer();

  const created = await postJSON('/api/product', { name: '测试产品' });
  assert.strictEqual(created.status, 200, '建产品失败');
  const script = await postJSON('/api/script', { product: '测试产品', name: '发布会脚本' });
  assert.strictEqual(script.status, 200, '建脚本失败');

  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const errors = [];
  const makePage = async (tag) => {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(tag + ' pageerror: ' + e.message));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      if (t.includes('favicon')) return;
      // 故意停服/重启期间的连接失败是预期现象
      if (t.includes('ERR_CONNECTION_REFUSED') || t.includes('Failed to load resource')) return;
      errors.push(tag + ' console: ' + t);
    });
    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForSelector('.row', { timeout: 10000 });
    await waitText(page, '#syncState', '协作已连接', 15000);
    return page;
  };

  const a = await makePage('A');
  const b = await makePage('B');
  console.log('OK 两个客户端同时打开同一脚本，WebSocket 已连接');
  await a.screenshot({ path: path.join(OUT, 'collab-01-two-clients.png') });

  // 1) 同时改同一行的不同列
  await Promise.all([
    a.fill('.row:nth-child(1) textarea[data-field="content"]', 'A 写的镜头内容'),
    b.fill('.row:nth-child(1) textarea[data-field="narration"]', 'B 写的口播'),
  ]);
  await a.waitForFunction(() => document.querySelector('.row:nth-child(1) textarea[data-field="narration"]').value === 'B 写的口播');
  await b.waitForFunction(() => document.querySelector('.row:nth-child(1) textarea[data-field="content"]').value === 'A 写的镜头内容');
  const aContent = await a.inputValue('.row:nth-child(1) textarea[data-field="content"]');
  const bNarration = await b.inputValue('.row:nth-child(1) textarea[data-field="narration"]');
  assert.strictEqual(aContent, 'A 写的镜头内容', 'A 自己的内容不应丢');
  assert.strictEqual(bNarration, 'B 写的口播', 'B 自己的口播不应丢');
  console.log('OK 同一行不同列并发修改，双方都拿到对方的值（不再后保存覆盖）');

  // 2) 在线位置：A 聚焦口播格，B 应看到彩色边框 + 名字标签
  await a.click('.row:nth-child(1) textarea[data-field="narration"]');
  await b.waitForFunction(() => {
    const cell = document.querySelector('.row:nth-child(1) .cell[data-key$="|narration"]');
    return !!cell && cell.classList.contains('peer-cell') && !!cell.querySelector('.peer-tag');
  }, null, { timeout: 10000 });
  const peerName = await b.textContent('.row:nth-child(1) .cell[data-key$="|narration"] .peer-tag');
  assert(peerName.trim().length > 0, '对方名字标签不应为空');
  console.log('OK B 能看到 A 正在编辑的单元格（标签：' + peerName.trim() + '）');
  await b.screenshot({ path: path.join(OUT, 'collab-02-presence.png') });

  // 3) A 新增一行，B 实时出现第二行
  await a.click('#addRow');
  await a.waitForFunction(() => document.querySelectorAll('.row').length === 2);
  await b.waitForFunction(() => document.querySelectorAll('.row').length === 2, null, { timeout: 10000 });
  assert.strictEqual(await b.$$eval('.row', (r) => r.length), 2, 'B 应看到新增行且不重复');
  console.log('OK 新增行实时同步到对方');

  // 等两边的编辑都确认落盘
  await a.waitForFunction(() => document.querySelector('#saveStatus').textContent.includes('已保存'), null, { timeout: 10000 });
  await b.waitForFunction(() => document.querySelector('#saveStatus').textContent.includes('已保存'), null, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 900));

  const beforeEpoch = (await collabSnapshot()).epoch;
  assert(beforeEpoch, '文档应有 epoch');

  // 4) 断线：停掉服务端，两边各自继续改
  await stopServer();
  console.log('服务端已停止，模拟网络中断');
  await new Promise((r) => setTimeout(r, 1200));
  await a.fill('.row:nth-child(1) textarea[data-field="copy"]', 'A 在断线时写的文案');
  await b.fill('.row:nth-child(2) textarea[data-field="content"]', 'B 在断线时写的内容');
  await new Promise((r) => setTimeout(r, 900));
  const syncA = (await a.textContent('#syncState')).trim();
  console.log('断线时 A 的连接状态：' + syncA);

  // 5) 重启服务端：数据目录不变
  await startServer();
  await waitHealth();
  console.log('服务端已重启');

  // 6) 两边都应在重连后把离线改动补上，且行数不翻倍
  await a.waitForFunction(
    () => document.querySelector('.row:nth-child(2) textarea[data-field="content"]').value === 'B 在断线时写的内容',
    null,
    { timeout: 45000 }
  );
  await b.waitForFunction(
    () => document.querySelector('.row:nth-child(1) textarea[data-field="copy"]').value === 'A 在断线时写的文案',
    null,
    { timeout: 45000 }
  );
  await a.waitForFunction(() => document.querySelectorAll('.row').length === 2, null, { timeout: 15000 });
  assert.strictEqual(await a.$$eval('.row', (r) => r.length), 2, '重连后不应产生重复行');
  await waitText(a, '#syncState', '协作已连接', 30000);
  console.log('OK 断线改动重连后合并，无重复内容');

  // 7) 刷新后仍在
  await b.reload({ waitUntil: 'load' });
  await b.waitForSelector('.row', { timeout: 10000 });
  await b.waitForFunction(
    () => document.querySelector('.row:nth-child(1) textarea[data-field="copy"]').value === 'A 在断线时写的文案' &&
          document.querySelector('.row:nth-child(2) textarea[data-field="content"]').value === 'B 在断线时写的内容',
    null,
    { timeout: 15000 }
  );
  assert.strictEqual(await b.$$eval('.row', (r) => r.length), 2, '刷新后仍是 2 行');
  console.log('OK 页面刷新后改动仍在');

  // 8) 磁盘一致性：协同.json 与 文案.json 都存在且包含最新值
  await new Promise((r) => setTimeout(r, 1200));
  const dir = path.join(DATA, '测试产品', '发布会脚本');
  const doc = JSON.parse(fs.readFileSync(path.join(dir, '文案.json'), 'utf8'));
  const collab = JSON.parse(fs.readFileSync(path.join(dir, '协同.json'), 'utf8'));
  const row1 = doc.shots.find((s) => s.content === 'A 写的镜头内容' || s.copy === 'A 在断线时写的文案');
  const row2 = doc.shots.find((s) => s.content === 'B 在断线时写的内容');
  assert.strictEqual(doc.shots.length, 2, '文案.json 应为 2 行');
  assert(row1 && row1.copy === 'A 在断线时写的文案' && row1.narration === 'B 写的口播', '文案.json 行 1 合并值不正确');
  assert(row2, '文案.json 缺少行 2');
  assert.strictEqual(collab.epoch, beforeEpoch, '重启后 epoch 不应变化');
  assert(collab.regs && Object.keys(collab.regs).length > 0, '协同.json 应有寄存器');
  console.log('OK 服务端重启后 epoch 不变，协同.json 与 文案.json 均含合并后的最新值');
  await a.screenshot({ path: path.join(OUT, 'collab-03-after-restart.png') });

  assert.deepStrictEqual(errors, [], '页面不应有 JS 错误：\n' + errors.join('\n'));
  await browser.close();
  await stopServer();
  console.log('\n全部端到端检查通过');
})().catch(async (err) => {
  console.error('FAIL', err && err.stack || err);
  await stopServer();
  process.exit(1);
});
