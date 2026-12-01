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

test('等尺寸直接返回原图，边缘格的像素统计与红框四边精确一致', () => {
    const a = image(93, 85), b = image(93, 85);
    rect(b, 64, 58, 29, 27);
    const base = PNG.sync.write(a), target = PNG.sync.write(b);
    const out = diffRegions(base, target);
    assert.equal(out.basePng, base);
    assert.equal(out.targetPng, target);
    assert.deepEqual(out.diffData, PNG.sync.read(out.diffPng).data);
    assert.equal(out.regions.length, 1);
    assert.equal(out.regions[0].diffPixels, 29 * 27);
    const { x, y, width, height } = out.regions[0].box;
    const annotated = PNG.sync.read(out.annotatedPng);
    const pixel = (px: number, py: number) => [...annotated.data.subarray((py * out.width + px) * 4, (py * out.width + px) * 4 + 4)];
    const red = [245, 30, 35, 255];
    for (const [px, py] of [[x + 20, y + 2], [x + 20, y + height - 3], [x + 2, y + 20], [x + width - 3, y + 20]]) {
        assert.deepEqual(pixel(px, py), red);
    }
    assert.deepEqual(pixel(x + 20, y + 3), [255, 255, 255, 255]);
    assert.deepEqual(pixel(x + 20, y + height - 4), [0, 0, 0, 255]);
});
