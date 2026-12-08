/* 阶段一端到端 UI 验证（模拟服务端，仅本机使用，不进入交付物） */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'http://127.0.0.1:18686';
const OUT = path.resolve(__dirname, 'screens');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push('console: ' + m.text());
  });

  const shot = async (name) => {
    await page.screenshot({ path: path.join(OUT, name), fullPage: false });
    console.log('screenshot ' + name);
  };

  await page.goto(BASE, { waitUntil: 'networkidle' });
  assert(await page.isVisible('.empty-card'), '空状态应显示');
  assert((await page.textContent('.empty-card h2')).includes('还没有产品'), '应提示新建产品');
  await shot('01-empty.png');

  // 新建产品
  await page.click('#addProduct');
  await page.fill('#modalInput', '测试产品');
  await page.click('#modalConfirm');
  await page.waitForSelector('#productSelect option[value="测试产品"]', { timeout: 5000, state: 'attached' });
  assert((await page.textContent('#productSelect')).includes('测试产品'), '产品下拉应出现新产品');

  // 新建脚本
  await page.click('#addScript');
  await page.fill('#modalInput', '发布会脚本');
  await page.click('#modalConfirm');
  await page.waitForSelector('.row', { timeout: 5000 });
  assert.strictEqual(await page.$$eval('.row', (r) => r.length), 1, '默认应只有一行');
  assert.strictEqual(await page.inputValue('.row .no-input'), '1', '默认镜头序号为 1');
  console.log('OK 产品/脚本创建、默认一行');

  // 编辑内容
  await page.fill('.row:nth-child(1) textarea[placeholder="画面里发生什么"]', '开场：主持人走进镜头，背景是产品海报');
  await page.fill('.row:nth-child(1) textarea[placeholder="口播逐字稿"]', '大家好，今天带大家看一款新产品。');
  await page.fill('.row:nth-child(1) textarea[placeholder="屏幕字幕 / 标题文案"]', '新品发布');

  // 加号增行
  await page.click('#addRow');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.$$eval('.row', (r) => r.length), 2, '加号后应有 2 行');
  assert.strictEqual(await page.$$eval('.no-input', (els) => els[1].value), '2', '新增行序号为 2');
  await page.fill('.row:nth-child(2) textarea[placeholder="画面里发生什么"]', '特写：产品细节');
  await page.waitForTimeout(900);
  assert((await page.textContent('#saveStatus')).includes('已保存'), '自动保存状态应为已保存');
  await shot('02-table.png');
  console.log('OK 表格编辑与增行、自动保存');

  // 右侧导入视频
  await page.setInputFiles('#clipFile', path.resolve(__dirname, 'test.mp4'));
  await page.waitForFunction(() => {
    const v = document.querySelector('#clipVideo');
    return v && Number.isFinite(v.duration) && v.duration > 0;
  }, { timeout: 20000 });
  assert(await page.isVisible('#clipEditor'), '剪辑面板应显示');
  assert(!(await page.isVisible('#clipDrop')), '拖入区应隐藏');
  await page.waitForFunction(() => document.querySelector('#ffStatus').textContent.includes('就绪'), { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('#clipFps').textContent.includes('25.00'), { timeout: 10000 });
  console.log('OK 剪辑面板导入视频，时长 ' + await page.evaluate(() => document.querySelector('#clipVideo').duration));

  // S 打点
  assert.strictEqual(await page.$$eval('.segment', (s) => s.length), 1, '导入后默认 1 个片段');
  await page.evaluate(() => { document.querySelector('#clipVideo').currentTime = 2.0; });
  await page.click('.panel-title');
  await page.keyboard.press('s');
  await page.waitForTimeout(250);
  await page.evaluate(() => { document.querySelector('#clipVideo').currentTime = 4.0; });
  await page.keyboard.press('s');
  await page.waitForTimeout(600);
  assert.strictEqual(await page.$$eval('.segment', (s) => s.length), 3, '两个打点应产生 3 个片段');
  assert.strictEqual(await page.textContent('#segCount'), '3', '片段计数应为 3');
  assert.strictEqual(await page.$$eval('.tl-cut', (s) => s.length), 2, '时间轴应有 2 个打点标记');
  console.log('OK S 打点与片段列表');

  // 清除打点
  await page.click('#clearCuts');
  await page.waitForTimeout(250);
  assert.strictEqual(await page.$$eval('.segment', (s) => s.length), 1, '清除后应回到 1 个片段');

  // 智能裁切（走 /api/split）
  await page.click('#smartCut');
  await page.waitForFunction(() => document.querySelectorAll('.segment').length === 3, { timeout: 20000 });
  const segTexts = await page.$$eval('.segment .seg-info span', (els) => els.map((e) => e.textContent));
  assert(segTexts[0].includes('00:00.00') && segTexts[0].includes('00:01.50'), '智能裁切首个片段应为 0–1.5s，实际 ' + segTexts[0]);
  assert.strictEqual(await page.$$eval('.tl-cut', (s) => s.length), 2, '智能裁切应写入 2 个切点');
  console.log('OK 智能裁切：' + segTexts.join(' | '));
  await shot('03-panel.png');

  // A / D 逐帧（按 ffprobe 返回的 25fps）
  const FPS = 25;
  await page.evaluate(() => { document.querySelector('#clipVideo').currentTime = 1.0; });
  const t0 = await page.evaluate(() => document.querySelector('#clipVideo').currentTime);
  await page.keyboard.press('d');
  const t1 = await page.evaluate(() => document.querySelector('#clipVideo').currentTime);
  await page.keyboard.press('a');
  await page.keyboard.press('a');
  const t2 = await page.evaluate(() => document.querySelector('#clipVideo').currentTime);
  assert(Math.abs(t1 - (t0 + 1 / FPS)) < 0.01, 'D 应前进 1/25 秒，实际 ' + (t1 - t0));
  assert(Math.abs(t2 - (t0 - 1 / FPS)) < 0.01, 'A 应后退 1/25 秒，实际 ' + (t2 - t0));
  console.log('OK A/D 按真实帧率逐帧');

  // 空格播放/暂停
  await page.keyboard.press('Space');
  await page.waitForTimeout(200);
  assert.strictEqual(await page.evaluate(() => document.querySelector('#clipVideo').paused), false, '空格应开始播放');
  await page.keyboard.press('Space');
  assert.strictEqual(await page.evaluate(() => document.querySelector('#clipVideo').paused), true, '再按空格应暂停');
  console.log('OK 空格播放/暂停');

  // 片段点击预览
  await page.click('.segment');
  await page.waitForSelector('#overlay:not(.hidden)', { timeout: 3000 });
  await page.waitForTimeout(500);
  assert.strictEqual(await page.evaluate(() => document.querySelector('#ovVideo').paused), false, '片段预览应自动播放');
  await page.keyboard.press('Space');
  assert.strictEqual(await page.evaluate(() => document.querySelector('#ovVideo').paused), true, '预览中空格应暂停');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#overlay').classList.contains('hidden'), { timeout: 3000 });
  console.log('OK 片段预览 / 空格 / Esc');
  await shot('04-segments.png');

  // 拖片段到镜头 1
  const dt = await page.evaluateHandle(() => {
    const seg = document.querySelector('.segment');
    const data = new DataTransfer();
    seg.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }));
    return data;
  });
  const types = await page.evaluate((data) => Array.from(data.types), dt);
  assert(types.includes('application/x-clip'), '拖拽应携带片段数据');
  await page.evaluate((data) => {
    const cell = document.querySelectorAll('.row .video-cell')[0];
    cell.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    cell.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  }, dt);
  await page.waitForFunction(() => document.querySelectorAll('.clip-card').length === 1, { timeout: 15000 });
  const stateInfo = await page.evaluate(async () => (await fetch('/api/_state')).json());
  assert.strictEqual(stateInfo.clipCalls.length, 1, '应调用一次切片接口');
  assert.strictEqual(stateInfo.clipCalls[0].shot, '1', '切片应按镜头序号 1 命名');
  assert.strictEqual(stateInfo.clipCalls[0].in, 0, '切片起点应为 0');
  assert.strictEqual(stateInfo.clipCalls[0].out, 1.5, '切片终点应为 1.5');
  await page.waitForTimeout(900);
  const savedDoc = await page.evaluate(async () => (await fetch('/api/doc?product=' + encodeURIComponent('测试产品') + '&script=' + encodeURIComponent('发布会脚本'))).json());
  assert.strictEqual(savedDoc.shots[0].video.src, 'script', '落盘后应引用脚本目录文件');
  assert.strictEqual(savedDoc.shots[0].video.file, '1.mp4', '落盘文件名应为 1.mp4');
  console.log('OK 片段拖入单元格并按镜头序号落盘：' + stateInfo.clipCalls[0].shot + '.mp4');

  // 点击表格里的视频预览
  await page.click('.clip-card');
  await page.waitForSelector('#overlay:not(.hidden)');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#overlay').classList.contains('hidden'));
  console.log('OK 表格视频预览');

  // ffmpeg 状态与设置面板
  await page.click('#ffStatus');
  await page.waitForSelector('#settingsModal:not(.hidden)', { timeout: 5000 });
  const detectText = await page.textContent('#ffDetectInfo');
  assert(detectText.includes('可用'), '设置面板应显示 ffmpeg 可用：' + detectText);
  assert(detectText.includes('ffprobe'), '设置面板应显示 ffprobe');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#settingsModal').classList.contains('hidden'), { timeout: 3000 });
  console.log('OK ffmpeg 状态与设置面板');

  // 外部视频拖入镜头 2（模拟 file drop，走 /api/upload）
  await page.evaluate(() => {
    const cell = document.querySelectorAll('.row .video-cell')[1];
    const data = new DataTransfer();
    const file = new File(['fake-video-bytes'], '产品演示.mp4', { type: 'video/mp4' });
    data.items.add(file);
    cell.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    cell.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await page.waitForTimeout(800);
  assert.strictEqual(await page.$$eval('.clip-card', (c) => c.length), 2, '镜头 2 应出现上传后的视频卡片');
  console.log('OK 外部视频拖入上传');

  await page.waitForTimeout(900);
  await shot('05-filled.png');

  // 记录时间轴位置，触发一次保存（A/D 会 saveEdit）
  await page.evaluate(() => { document.querySelector('#clipVideo').currentTime = 1.0; });
  await page.keyboard.press('d');
  await page.keyboard.press('a');
  await page.waitForTimeout(900);

  // 刷新验证持久化（服务端保存）
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.row', { timeout: 5000 });
  assert.strictEqual(await page.$$eval('.row', (r) => r.length), 2, '刷新后应保留 2 行');
  assert.strictEqual(await page.$$eval('.clip-card', (c) => c.length), 2, '刷新后应保留 2 个视频');
  assert((await page.inputValue('.row:nth-child(1) .no-input')) === '1', '刷新后序号保持');
  assert((await page.inputValue('.row:nth-child(1) textarea[placeholder="口播逐字稿"]')).includes('大家好'), '刷新后口播内容保持');

  // 剪辑面板状态恢复：原片、切点、帧率、时间轴位置
  await page.waitForFunction(() => document.querySelector('#clipFps').textContent.includes('25.00'), { timeout: 15000 });
  assert(await page.isVisible('#clipEditor'), '刷新后剪辑面板应恢复原片');
  assert.strictEqual(await page.$$eval('.segment', (s) => s.length), 3, '刷新后片段应保持 3 个');
  assert.strictEqual(await page.$$eval('.tl-cut', (s) => s.length), 2, '刷新后切点应保持 2 个');
  const resumed = await page.evaluate(() => document.querySelector('#clipVideo').currentTime);
  assert(Math.abs(resumed - 1.0) < 0.2, '刷新后时间轴位置应恢复到 1s 附近，实际 ' + resumed);
  await shot('06-reload.png');
  console.log('OK 刷新持久化（含剪辑面板原片/切点/时间轴位置 ' + resumed.toFixed(2) + 's）');

  // 落盘后的视频刷新后仍能播放
  await page.click('.clip-card');
  await page.waitForSelector('#overlay:not(.hidden)');
  await page.waitForTimeout(600);
  assert.strictEqual(await page.evaluate(() => document.querySelector('#ovVideo').paused), false, '刷新后落盘视频应能播放');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#overlay').classList.contains('hidden'));
  console.log('OK 落盘视频刷新后可播放');

  // 产品切换：再建一个产品，验证切换后数据独立
  await page.click('#addProduct');
  await page.fill('#modalInput', '第二个产品');
  await page.click('#modalConfirm');
  await page.waitForTimeout(600);
  assert((await page.textContent('.empty-card h2')).includes('还没有脚本'), '新产品应显示空脚本状态');
  await page.selectOption('#productSelect', '测试产品');
  await page.waitForTimeout(700);
  assert.strictEqual(await page.$$eval('.row', (r) => r.length), 2, '切回产品后应恢复脚本数据');
  console.log('OK 产品切换');

  if (errors.length) {
    console.error('前端错误：\n' + errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('ALL PASS');
  }
  await browser.close();
})().catch((err) => {
  console.error('TEST FAILED: ' + err.message);
  process.exit(1);
});
