/* 仅用于本机联调 UI 的模拟服务端（不进入交付物） */
const http = require('http');
const fs = require('fs');
const path = require('path');

const WEB = path.resolve(__dirname, '../web');
const VIDEO = path.resolve(__dirname, 'test.mp4');
const PORT = 18686;

const products = new Map(); // name -> Map(script -> doc)
const tempFiles = new Set();
const splitJobs = new Map();
const clipCalls = [];
let envState = {
  ffmpeg: { name: 'ffmpeg', ok: true, path: 'C:\\ffmpeg\\bin\\ffmpeg.exe', version: 'ffmpeg version mock', source: '系统 PATH' },
  ffprobe: { name: 'ffprobe', ok: true, path: 'C:\\ffmpeg\\bin\\ffprobe.exe', version: 'ffprobe version mock', source: '系统 PATH' },
  ready: true,
  platform: 'win32',
  settings: { ffmpeg: '', ffprobe: '' },
};

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req, limit = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function defaultDoc(product, script) {
  return {
    version: 1,
    product,
    script,
    shots: [{ id: 'seed', no: '1', content: '', narration: '', copy: '', video: null }],
  };
}

function serveVideo(req, res) {
  const stat = fs.statSync(VIDEO);
  const range = req.headers.range;
  if (req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Length': stat.size,
    });
    return res.end();
  }
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
    });
    fs.createReadStream(VIDEO, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': stat.size,
  });
  fs.createReadStream(VIDEO).pipe(res);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  try {
    if (p === '/api/health') return json(res, 200, { ok: true });

    if (p === '/api/env') {
      if (req.method === 'GET') return json(res, 200, envState);
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      envState.settings = { ffmpeg: body.ffmpeg || '', ffprobe: body.ffprobe || '' };
      if (body.ffmpeg && !/ffmpeg/i.test(body.ffmpeg)) {
        return json(res, 400, { error: 'ffmpeg 路径不存在或不可用：' + body.ffmpeg });
      }
      if (body.ffmpeg) {
        envState.ffmpeg = { ...envState.ffmpeg, path: body.ffmpeg, ok: true, source: '手动指定' };
      }
      return json(res, 200, envState);
    }

    if (p === '/api/probe' && req.method === 'POST') {
      await readBody(req);
      return json(res, 200, { fps: 25, duration: 0, width: 320, height: 180 });
    }

    if (p === '/api/split' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const id = 'job-' + (splitJobs.size + 1);
      splitJobs.set(id, {
        id,
        state: 'done',
        progress: 1,
        message: 'mock 识别到 3 个片段',
        segments: [
          { index: 1, start: 0, end: 1.5 },
          { index: 2, start: 1.5, end: 3 },
          { index: 3, start: 3, end: 5.5 },
        ],
        threshold: body.threshold,
      });
      return json(res, 200, { id });
    }

    if (p.startsWith('/api/split/') && req.method === 'GET') {
      const id = decodeURIComponent(p.slice('/api/split/'.length));
      const job = splitJobs.get(id);
      if (!job) return json(res, 404, { error: '任务不存在' });
      return json(res, 200, job);
    }

    if (p === '/api/clip' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      clipCalls.push(body);
      return json(res, 200, { file: body.shot + '.mp4', duration: body.out - body.in, fps: 25 });
    }

    if (p === '/api/_state') return json(res, 200, { clipCalls, splits: splitJobs.size });

    if (p === '/api/tree') {
      const list = [...products.entries()].map(([name, scripts]) => ({ name, scripts: [...scripts.keys()] }));
      return json(res, 200, { products: list });
    }

    if (p === '/api/product' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      if (products.has(body.name)) return json(res, 409, { error: '同名产品已存在' });
      products.set(body.name, new Map());
      return json(res, 200, { name: body.name });
    }

    if (p === '/api/script' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const scripts = products.get(body.product);
      if (!scripts) return json(res, 404, { error: '产品不存在' });
      if (scripts.has(body.name)) return json(res, 409, { error: '同名脚本已存在' });
      scripts.set(body.name, defaultDoc(body.product, body.name));
      return json(res, 200, { product: body.product, name: body.name });
    }

    if (p === '/api/doc') {
      const product = url.searchParams.get('product');
      const script = url.searchParams.get('script');
      const scripts = products.get(product);
      if (!scripts) return json(res, 404, { error: '产品或脚本不存在' });
      if (req.method === 'GET') {
        if (!scripts.has(script)) return json(res, 404, { error: '产品或脚本不存在' });
        return json(res, 200, scripts.get(script));
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8'));
        scripts.set(script, body);
        return json(res, 200, { ok: true, updatedAt: new Date().toISOString() });
      }
    }

    if (p === '/api/upload' || p === '/api/temp') {
      await readBody(req, 500 * 1024 * 1024);
      if (p === '/api/temp') {
        tempFiles.add('test.mp4');
        return json(res, 200, { file: 'test.mp4' });
      }
      const shot = url.searchParams.get('shot') || 'clip';
      return json(res, 200, { file: shot + '.mp4' });
    }

    if (p.startsWith('/media/')) return serveVideo(req, res);

    const rel = p === '/' ? 'index.html' : p.replace(/^\//, '');
    const file = path.join(WEB, rel);
    if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    json(res, 500, { error: String(err && err.message) });
  }
});

server.listen(PORT, () => console.log('mock server on ' + PORT));
