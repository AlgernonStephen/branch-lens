import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const output = path.resolve(import.meta.dirname, '../build');
mkdirSync(output, { recursive: true });

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc;
});
function pngChunk(type, data = Buffer.alloc(0)) {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    chunk.write(type, 4, 4, 'ascii');
    data.copy(chunk, 8);
    let crc = 0xffffffff;
    for (const byte of chunk.subarray(4, -4)) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
    return chunk;
}

function renderPng(size, colorAt) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size);
    header.writeUInt32BE(size, 4);
    header[8] = 8;
    header[9] = 6;
    const stride = 4 * size + 1;
    const scanlines = Buffer.alloc(stride * size);
    const offsets = size <= 64 ? [0.125, 0.375, 0.625, 0.875] : [0.25, 0.75];
    for (let row = 0; row < size; row++) {
        for (let column = 0; column < size; column++) {
            let r = 0, g = 0, b = 0, alpha = 0;
            for (const dy of offsets) {
                for (const dx of offsets) {
                    const color = colorAt((column + dx) / size, (row + dy) / size);
                    if (!color) continue;
                    r += color[0];
                    g += color[1];
                    b += color[2];
                    alpha++;
                }
            }
            if (!alpha) continue;
            const offset = row * stride + 1 + 4 * column;
            scanlines[offset] = Math.round(r / alpha);
            scanlines[offset + 1] = Math.round(g / alpha);
            scanlines[offset + 2] = Math.round(b / alpha);
            scanlines[offset + 3] = Math.round(255 * alpha / (offsets.length ** 2));
        }
    }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(scanlines)), pngChunk('IEND')
    ]);
}

const trunkColor = [18, 23, 34];
const prismPolygons = [
    { points: [[7, 57], [7, 24], [21, 38], [21, 57]], color: trunkColor },
    { points: [[7, 24], [24, 7], [38, 7], [38, 21], [21, 38]], color: trunkColor },
    { points: [[26, 48], [26, 38], [57, 7], [57, 31], [40, 48]], color: [0, 113, 227] }
];

function prismColor(x, y, inset) {
    const scale = 64 / (1 - 2 * inset);
    const prismX = (x - inset) * scale;
    const prismY = (y - inset) * scale;
    for (const { points, color } of prismPolygons) {
        let positive = false, negative = false;
        for (let i = 0; i < points.length; i++) {
            const [ax, ay] = points[i];
            const [bx, by] = points[(i + 1) % points.length];
            const cross = (bx - ax) * (prismY - ay) - (by - ay) * (prismX - ax);
            positive ||= cross > 0;
            negative ||= cross < 0;
            if (positive && negative) break;
        }
        if (!positive || !negative) return color;
    }
    return null;
}

const appIconSize = 1024;
const tileHalfExtent = 0.402;
const tileRadius = 0.181;
const tileInnerHalfSide = tileHalfExtent - tileRadius;
const tileBorder = [216, 226, 240];

function appColor(x, y) {
    const corner = Math.hypot(
        Math.max(Math.abs(x - 0.5) - tileInnerHalfSide, 0),
        Math.max(Math.abs(y - 0.5) - tileInnerHalfSide, 0)
    );
    if (corner > tileRadius) return null;
    if (corner > tileRadius - 1.5 / appIconSize) return tileBorder;
    const gradient = (y - (0.5 - tileHalfExtent)) / (2 * tileHalfExtent);
    return prismColor(x, y, 0.22) ?? [255 - 15 * gradient, 255 - 10 * gradient, 255 - 3 * gradient];
}

const fullIcon = path.join(output, 'icon.png');
writeFileSync(fullIcon, renderPng(appIconSize, appColor));

const sizes = [16, 32, 48, 64, 128, 256];
const icoHeader = Buffer.alloc(6 + 16 * sizes.length);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(sizes.length, 4);
let position = icoHeader.length;
const images = sizes.map((size, index) => {
    const image = renderPng(size, appColor);
    const entry = 6 + 16 * index;
    icoHeader[entry] = icoHeader[entry + 1] = size % 256;
    icoHeader.writeUInt16LE(1, entry + 4);
    icoHeader.writeUInt16LE(32, entry + 6);
    icoHeader.writeUInt32LE(image.length, entry + 8);
    icoHeader.writeUInt32LE(position, entry + 12);
    position += image.length;
    return image;
});
writeFileSync(path.join(output, 'icon.ico'), Buffer.concat([icoHeader, ...images]));

const black = [0, 0, 0];
const trayColor = (x, y) => prismColor(x, y, 0.04) ? black : null;
writeFileSync(path.join(output, 'trayTemplate.png'), renderPng(18, trayColor));
writeFileSync(path.join(output, 'trayTemplate@2x.png'), renderPng(36, trayColor));

if (process.platform === 'darwin' && existsSync('/usr/bin/sips') && existsSync('/usr/bin/iconutil')) {
    const temp = mkdtempSync(path.join(tmpdir(), 'branch-lens-icons-'));
    const iconset = path.join(temp, 'BranchLens.iconset');
    mkdirSync(iconset);
    const icns = path.join(output, 'icon.icns');
    const types = [
        [16, 'icp4', 'ic11'], [32, 'icp5', 'ic12'], [128, 'ic07', 'ic13'],
        [256, 'ic08', 'ic14'], [512, 'ic09', 'ic10']
    ];
    const chunks = [];
    try {
        for (const [size, standard, retina] of types) {
            for (const scale of [1, 2]) {
                const file = path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`);
                execFileSync('/usr/bin/sips', ['-z', String(size * scale), String(size * scale), fullIcon, '--out', file]);
                const image = readFileSync(file);
                const header = Buffer.alloc(8);
                header.write(scale === 1 ? standard : retina);
                header.writeUInt32BE(image.length + 8, 4);
                chunks.push(header, image);
            }
        }
        const result = spawnSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', icns], { encoding: 'utf8' });
        if (result.status !== 0) {
            // 部分沙箱的 iconutil 拒绝合法 iconset，直接封装 sips 生成的 PNG。
            const header = Buffer.alloc(8);
            header.write('icns');
            header.writeUInt32BE(8 + chunks.reduce((total, chunk) => total + chunk.length, 0), 4);
            writeFileSync(icns, Buffer.concat([header, ...chunks]));
            console.log('已用 PNG 图层封装 macOS ICNS 图标。');
        }
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}
console.log('枝镜应用及托盘图标已生成。');
