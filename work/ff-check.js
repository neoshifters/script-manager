'use strict';
// 用真实 ffmpeg 验证服务端将要执行的命令行（与 tools.go 保持一致）
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const work = __dirname;
const src = path.join(work, 'scene-src.mp4');

function run(bin, args) {
  return spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function parseTimecode(s) {
  const parts = String(s).trim().replace(/^\+/, '').split(':');
  if (parts.length !== 3) return null;
  return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
}

function fail(msg) {
  console.error('FAIL: ' + msg);
  process.exit(1);
}

// 1. 造一个 3 段纯色视频（0-2s 深灰、2-4s 白、4-6s 蓝），帧率 25fps
if (!fs.existsSync(src)) {
  const gen = run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x101010:s=320x180:d=2:r=25',
    '-f', 'lavfi', '-i', 'color=c=0xf0f0f0:s=320x180:d=2:r=25',
    '-f', 'lavfi', '-i', 'color=c=0x2060ff:s=320x180:d=2:r=25',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src,
  ]);
  if (gen.status !== 0) fail('生成测试视频失败: ' + gen.stderr);
}
console.log('测试原片:', src, fs.statSync(src).size, 'bytes');

// 2. ffprobe（与 probeFile 相同参数）
const probe = run('ffprobe', [
  '-v', 'error', '-select_streams', 'v:0',
  '-show_entries', 'stream=avg_frame_rate,r_frame_rate,width,height,duration:format=duration',
  '-of', 'json', src,
]);
if (probe.status !== 0) fail('ffprobe 失败: ' + probe.stderr);
const info = JSON.parse(probe.stdout);
const st = info.streams[0];
const rate = (s) => {
  if (!s || s === '0/0') return 0;
  const [a, b] = String(s).split('/').map(Number);
  return b ? a / b : Number(s) || 0;
};
const fps = rate(st.avg_frame_rate) || rate(st.r_frame_rate);
const duration = Number(info.format.duration) || Number(st.duration) || 0;
console.log('probe:', { fps, duration, w: st.width, h: st.height });
if (Math.abs(fps - 25) > 0.01) fail('帧率解析错误: ' + fps);
if (Math.abs(duration - 6) > 0.1) fail('时长解析错误: ' + duration);

// 3. 画面变化检测（与 detectCuts 相同参数），解析 stderr 的 pts_time 与 stdout 的 out_time
const detect = spawnSync('ffmpeg', [
  '-hide_banner', '-nostdin', '-v', 'info',
  '-i', src,
  '-filter:v', 'scdet=threshold=30,metadata=print:key=lavfi.scd.time',
  '-an', '-sn',
  '-progress', 'pipe:1', '-nostats',
  '-f', 'null', '-',
], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
if (detect.status !== 0) fail('画面检测失败: ' + detect.stderr.slice(-800));

const cuts = [];
for (const line of detect.stderr.split(/\r?\n/)) {
  const idx = line.indexOf('lavfi.scd.time=');
  if (idx < 0) continue;
  let rest = line.slice(idx + 'lavfi.scd.time='.length);
  const end = rest.search(/[ \t\r]/);
  if (end > 0) rest = rest.slice(0, end);
  const t = Number(rest);
  if (Number.isFinite(t)) cuts.push(t);
}
let lastProgress = 0;
for (const line of detect.stdout.split(/\r?\n/)) {
  const v = line.trim();
  if (v.startsWith('out_time=')) {
    const t = parseTimecode(v.slice('out_time='.length));
    if (t != null) lastProgress = t;
  }
}
console.log('检测切点:', cuts, '最后进度:', lastProgress);
if (lastProgress < duration - 0.5) fail('进度解析异常: ' + lastProgress);
if (cuts.length < 2) fail('未识别到 2 个以上切点');

// 与 buildSegments 相同的合并规则
const points = [0];
for (const c of cuts) {
  if (c <= 0.15 || c >= duration - 0.15) continue;
  if (c - points[points.length - 1] < 0.5) continue;
  points.push(Math.round(c * 1000) / 1000);
}
points.push(duration);
const segs = [];
for (let i = 0; i < points.length - 1; i++) {
  const s = points[i];
  const e = points[i + 1];
  if (e - s >= 0.3) segs.push({ index: segs.length + 1, start: s, end: e });
}
console.log('片段:', segs);
if (segs.length < 3) fail('片段数量不足: ' + segs.length);

// 4. 按镜头序号切片（与 handleClip 相同参数），输出到临时目录
const out = path.join(work, 'clip-2.mp4');
const seg = segs[1];
const clip = run('ffmpeg', [
  '-hide_banner', '-nostdin', '-v', 'error', '-y',
  '-ss', seg.start.toFixed(3), '-i', src, '-t', (seg.end - seg.start).toFixed(3),
  '-map', '0:v:0', '-map', '0:a:0?',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
  out,
]);
if (clip.status !== 0) fail('切片失败: ' + clip.stderr);
const outProbe = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]);
const outDur = Number(String(outProbe.stdout).trim());
console.log('切片:', out, fs.statSync(out).size, 'bytes, 时长', outDur);
if (!(outDur > (seg.end - seg.start) - 0.3 && outDur < (seg.end - seg.start) + 0.3)) {
  fail('切片时长不符: ' + outDur);
}

console.log('ALL PASS');
