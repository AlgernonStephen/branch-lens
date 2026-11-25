import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { diffRegions } from './diffRegions.js';
function image(w: number, h: number) {
    const p = new PNG({ width: w, height: h });
    p.data.fill(255);
    return p;
}

function rect(p: PNG, x: number, y: number, w: number, h: number) {
    for (let yy = y; yy < y + h; yy++)
        for (let xx = x; xx < x + w; xx++) {
            const i = (yy * p.width + xx) * 4;
            p.data[i] = 0;
            p.data[i + 1] = 0;
            p.data[i + 2] = 0;
        }
}
test('像素差区域合并、编号绘制和尺寸归一化', () => {
    const a = image(120, 100), b = image(128, 100);
    rect(b, 20, 20, 10, 10);
    rect(b, 45, 20, 10, 10);
    const out = diffRegions(PNG.sync.write(a), PNG.sync.write(b));
    assert.equal(out.width, 128);
    assert.equal(out.height, 100);
    assert.equal(out.regions.length, 1);
    assert.ok(out.totalDiffRatio > 0);
    const annotated = PNG.sync.read(out.annotatedPng), box = out.regions[0].box;
    const i = (box.y * 128 + box.x) * 4;
    assert.equal(annotated.data[i], 245);
    assert.equal(annotated.data[i + 1], 30);
});
test('相同图片不产生噪点', () => {
    const a = image(40, 40);
    const out = diffRegions(PNG.sync.write(a), PNG.sync.write(a));
    assert.equal(out.regions.length, 0);
    assert.equal(out.totalDiffRatio, 0);
});
test('过滤孤立的微小像素噪点', () => {
    const a = image(100, 100), b = image(100, 100);
    rect(b, 50, 50, 1, 1);
    const out = diffRegions(PNG.sync.write(a), PNG.sync.write(b));
    assert.equal(out.regions.length, 0);
});
