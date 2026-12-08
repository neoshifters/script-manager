'use strict';
/* 阶段三前端 CRDT 纯逻辑测试（不依赖浏览器） */
const assert = require('assert');
const path = require('path');
const Collab = require(path.join(__dirname, '..', 'web', 'collab.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok - ' + name);
}

test('同一行不同列并发修改都保留', () => {
  const a = Collab.createState('e1');
  const b = Collab.createState('e1');
  const now = Date.now();
  a.seen = now;
  b.seen = now;
  const id = 'shot-1';
  const ka = Collab.shotKey(id, 'narration');
  const kb = Collab.shotKey(id, 'copy');
  a.regs[ka] = { t: now + 1, s: 'A', v: '口播A' };
  b.regs[kb] = { t: now + 1, s: 'B', v: '文案B' };

  Collab.mergeRegs(a, b.regs);
  Collab.mergeRegs(b, a.regs);
  assert.strictEqual(a.regs[ka].v, '口播A');
  assert.strictEqual(a.regs[kb].v, '文案B');
  assert.deepStrictEqual(a.regs, b.regs);
});

test('旧时间戳不会覆盖新值，重复合并幂等', () => {
  const st = Collab.createState('e1');
  const key = Collab.shotKey('x', 'content');
  Collab.mergeRegs(st, { [key]: { t: 100, s: 'A', v: '新' } });
  const repeat = Collab.mergeRegs(st, { [key]: { t: 100, s: 'A', v: '新' } });
  assert.strictEqual(Object.keys(repeat).length, 0);
  Collab.mergeRegs(st, { [key]: { t: 90, s: 'Z', v: '旧' } });
  assert.strictEqual(st.regs[key].v, '新');
});

test('时间相同时按站点稳定胜负，双端收敛', () => {
  const a = Collab.createState('e1');
  const b = Collab.createState('e1');
  const key = Collab.shotKey('x', 'no');
  a.regs[key] = { t: 200, s: 'B', v: '2' };
  b.regs[key] = { t: 200, s: 'A', v: '1' };
  Collab.mergeRegs(a, b.regs);
  Collab.mergeRegs(b, a.regs);
  assert.strictEqual(a.regs[key].v, '2');
  assert.deepStrictEqual(a.regs, b.regs);
});

test('离线期间新增行，重连补发不产生重复行', () => {
  const server = Collab.createState('e1');
  const a = Collab.createState('e1');
  const b = Collab.createState('e1');
  a.seen = b.seen = Date.now();

  const madeA = Collab.createShot(a, 'A', '1');
  Collab.mergeRegs(server, madeA.regs);
  Collab.mergeRegs(b, madeA.regs);

  // B 断线期间 A 又加了一行；B 本地没有，重连后补发自己的全部寄存器
  const madeA2 = Collab.createShot(a, 'A', '2');
  Collab.mergeRegs(server, madeA2.regs);

  // B 重连：先收 hello 快照，再全量补发自己的寄存器（含旧的 madeA）
  Collab.mergeRegs(b, server.regs);
  Collab.mergeRegs(server, b.regs);
  Collab.mergeRegs(b, server.regs);

  const doc = Collab.project(b, 'p', 's');
  assert.strictEqual(doc.shots.length, 2, '不应出现重复行');
  assert.deepStrictEqual(doc.shots.map((s) => s.no), ['1', '2']);
  assert.deepStrictEqual(b.regs, server.regs);
});

test('删除墓碑过滤且在合并后不复活', () => {
  const st = Collab.createState('e1');
  st.seen = Date.now();
  const made = Collab.createShot(st, 'A', '1');
  Collab.setReg(st, Collab.shotKey(made.id, 'content'), '会被删掉', 'A');
  assert.strictEqual(Collab.project(st, 'p', 's').shots.length, 1);

  const del = Collab.deleteShot(st, 'A', made.id);
  assert.strictEqual(Collab.project(st, 'p', 's').shots.length, 0);
  // 另一端的旧寄存器（无墓碑）合并进来也不能复活
  const other = { [Collab.shotKey(made.id, 'content')]: { t: made.regs[Collab.shotKey(made.id, 'order')].t, s: 'B', v: '旧内容' } };
  Collab.mergeRegs(st, other);
  assert.strictEqual(Collab.project(st, 'p', 's').shots.length, 0);
  assert.ok(del[Collab.shotKey(made.id, 'dead')]);
});

test('剪辑面板寄存器与文档投影一致', () => {
  const st = Collab.createState('e1');
  st.seen = Date.now();
  Collab.setReg(st, Collab.editKey('source'), 'a.mp4', 'A');
  Collab.setReg(st, Collab.editKey('fps'), 25, 'A');
  Collab.setReg(st, Collab.editKey('cuts'), [1.5, 3], 'A');
  const doc = Collab.project(st, 'p', 's');
  assert.strictEqual(doc.edit.source, 'a.mp4');
  assert.strictEqual(doc.edit.fps, 25);
  assert.deepStrictEqual(doc.edit.cuts, [1.5, 3]);
  // 清空原片后 edit 整体消失
  Collab.setReg(st, Collab.editKey('source'), null, 'A');
  assert.strictEqual(Collab.project(st, 'p', 's').edit, null);
});

console.log('\n' + passed + ' tests passed');
