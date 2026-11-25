import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import type { AnnotatedRegion } from '../types.js';
import type { DomElement } from './capture.js';
const digits: Record<string, string[]> = {
    '0': ['111', '101', '101', '101', '111'],
    '1': ['010', '110', '010', '010', '111'],
    '2': ['111', '001', '111', '100', '111'],
    '3': ['111', '001', '111', '001', '111'],
    '4': ['101', '101', '111', '001', '001'],
    '5': ['111', '100', '111', '001', '111'],
    '6': ['111', '100', '111', '101', '111'],
    '7': ['111', '001', '010', '010', '010'],
    '8': ['111', '101', '111', '101', '111'],
    '9': ['111', '101', '111', '001', '111']
};
export function diffRegions(baseBuffer: Buffer, targetBuffer: Buffer, baseDom: DomElement[] = [], targetDom: DomElement[] = []) {
    const a = PNG.sync.read(baseBuffer), b = PNG.sync.read(targetBuffer);
    const width = Math.max(a.width, b.width), height = Math.max(a.height, b.height);
    const normalize = (p: PNG) => {
        const n = new PNG({ width, height });
        n.data.fill(255);
        PNG.bitblt(p, n, 0, 0, p.width, p.height, 0, 0);
        return n;
    };
    const base = normalize(a), target = normalize(b), diff = new PNG({ width, height });
    const count = pixelmatch(base.data, target.data, diff.data, width, height, {
        threshold: .12,
        includeAA: false,
        diffMask: true
    });
    const cols = Math.ceil(width / 8), rows = Math.ceil(height / 8), cells = new Uint8Array(cols * rows), pixels: number[] = [];
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const idx = y * width + x;
            if (diff.data[idx * 4 + 3]) {
                cells[Math.floor(y / 8) * cols + Math.floor(x / 8)] = 1;
                pixels.push(idx);
            }
        }
    const expanded = new Uint8Array(cells.length);
    for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++)
            if (cells[y * cols + x])
                for (let dy = -2; dy <= 2; dy++)
                    for (let dx = -2; dx <= 2; dx++) {
                        const xx = x + dx, yy = y + dy;
                        if (xx >= 0 && yy >= 0 && xx < cols && yy < rows)
                            expanded[yy * cols + xx] = 1;
                    }
    const boxes: {
        x: number;
        y: number;
        width: number;
        height: number;
    }[] = [];
    for (let k = 0; k < expanded.length; k++)
        if (expanded[k]) {
            expanded[k] = 0;
            const q = [k];
            let minX = cols, minY = rows, maxX = 0, maxY = 0;
            for (let j = 0; j < q.length; j++) {
                const x = q[j] % cols, y = Math.floor(q[j] / cols);
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
                for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const xx = x + dx, yy = y + dy, n = yy * cols + xx;
                    if (xx >= 0 && yy >= 0 && xx < cols && yy < rows && expanded[n]) {
                        expanded[n] = 0;
                        q.push(n);
                    }
                }
            }
            const box = {
                x: minX * 8,
                y: minY * 8,
                width: Math.min(width, (maxX + 1) * 8) - minX * 8,
                height: Math.min(height, (maxY + 1) * 8) - minY * 8
            };
            if (!((box.width < 10 || box.height < 10) && box.width * box.height < 200))
                boxes.push(box);
        }
    for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length;) {
            const a = boxes[i], b = boxes[j];
            if (a.x <= b.x + b.width + 20 && b.x <= a.x + a.width + 20 && a.y <= b.y + b.height + 20 && b.y <= a.y + a.height + 20) {
                const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
                a.width = Math.max(a.x + a.width, b.x + b.width) - x;
                a.height = Math.max(a.y + a.height, b.y + b.height) - y;
                a.x = x;
                a.y = y;
                boxes.splice(j, 1);
                j = i + 1;
            }
            else
                j++;
        }
    for (let i = boxes.length - 1; i >= 0; i--) {
        const box = boxes[i];
        const points = pixels.filter(p => p % width >= box.x && p % width < box.x + box.width && Math.floor(p / width) >= box.y && Math.floor(p / width) < box.y + box.height);
        if (points.length) {
            let minX = width, maxX = 0, minY = height, maxY = 0;
            for (const p of points) {
                const x = p % width, y = Math.floor(p / width);
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
            }
            const w = maxX - minX + 1, h = maxY - minY + 1;
            if ((w < 10 || h < 10) && w * h < 200)
                boxes.splice(i, 1);
        }
    }
    boxes.sort((a, b) => a.y - b.y || a.x - b.x);
    const annotated = normalize(b);
    const set = (x: number, y: number, r: number, g: number, bl: number) => {
        if (x >= 0 && y >= 0 && x < width && y < height) {
            const p = (y * width + x) * 4;
            annotated.data[p] = r;
            annotated.data[p + 1] = g;
            annotated.data[p + 2] = bl;
            annotated.data[p + 3] = 255;
        }
    };
    const regions: AnnotatedRegion[] = boxes.slice(0, 12).map((box, index) => {
        const n = pixels.filter(p => {
            const x = p % width, y = Math.floor(p / width);
            return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
        }).length;
        for (let y = box.y; y < box.y + box.height; y++)
            for (let x = box.x; x < box.x + box.width; x++)
                if (x < box.x + 3 || x >= box.x + box.width - 3 || y < box.y + 3 || y >= box.y + box.height - 3)
                    set(x, y, 245, 30, 35);
        const label = String(index + 1), bw = label.length * 8 + 6;
        for (let y = box.y; y < Math.min(height, box.y + 17); y++)
            for (let x = box.x; x < Math.min(width, box.x + bw); x++)
                set(x, y, 245, 30, 35);
        [...label].forEach((d, k) => digits[d].forEach((row, yy) => [...row].forEach((v, xx) => {
            if (v === '1')
                for (let sy = 0; sy < 2; sy++)
                    for (let sx = 0; sx < 2; sx++)
                        set(box.x + 3 + k * 8 + xx * 2 + sx, box.y + 3 + yy * 2 + sy, 255, 255, 255);
        })));
        const hits = (dom: DomElement[]) => dom.filter(e => e.rect.x < box.x + box.width && e.rect.x + e.rect.width > box.x && e.rect.y < box.y + box.height && e.rect.y + e.rect.height > box.y).map(e => `${e.tag}：${e.text}`);
        const before = hits(baseDom), after = hits(targetDom);
        const hints = [...before.filter(x => !after.includes(x)).map(x => `消失：${x}`), ...after.filter(x => !before.includes(x)).map(x => `新增：${x}`)].slice(0, 10);
        return {
            id: index + 1,
            box,
            normBox: {
                x: box.x / width,
                y: box.y / height,
                width: box.width / width,
                height: box.height / height
            },
            diffPixels: n,
            diffRatio: n / (box.width * box.height),
            category: '综合改动',
            title: '页面区域发生变化',
            description: '该区域存在视觉差异。',
            relatedFiles: [],
            domHints: hints
        };
    });
    return {
        width,
        height,
        totalDiffRatio: count / (width * height),
        regions,
        diffPng: PNG.sync.write(diff),
        annotatedPng: PNG.sync.write(annotated),
        basePng: PNG.sync.write(base),
        targetPng: PNG.sync.write(target)
    };
}
