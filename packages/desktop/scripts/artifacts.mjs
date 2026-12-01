import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const appLimit = 60 * 1024 * 1024;
export const dmgLimit = 25 * 1024 * 1024;
export const bundleId = 'com.branchlens.desktop';

export async function appBytes(dir) {
    const sizes = await Promise.all((await readdir(dir, { withFileTypes: true })).map(async entry => {
        const file = path.join(dir, entry.name);
        if (entry.name === 'Electron Framework' || entry.name === 'Electron Framework.framework') {
            throw new Error('枝镜应用中存在旧版桌面运行库');
        }
        return entry.isDirectory() ? appBytes(file) : (await lstat(file)).size;
    }));
    return sizes.reduce((total, bytes) => total + bytes, 0);
}

export function checkSize(label, bytes, limit) {
    if (bytes >= limit) throw new Error(`${label} 为 ${bytes} 字节，必须小于 ${limit} 字节`);
    console.log(`${label}：${bytes} 字节（${(bytes / 1024 ** 2).toFixed(2)} MiB）`);
}

export async function writeUpdateMetadata(dmg, version, publishedAt = new Date().toISOString()) {
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(dmg)) hash.update(bytes);
    const sha256 = hash.digest('hex');
    const size = (await stat(dmg)).size;
    const tag = `v${version}`;
    const filename = path.basename(dmg);
    const manifest = {
        version, tag, publishedAt, notes: `枝镜 ${version}`,
        url: `https://github.com/AlgernonStephen/branch-lens/releases/download/${tag}/${filename}`,
        sha256, size
    };
    await writeFile(`${dmg}.sha256`, `${sha256}  ${filename}\n`);
    await writeFile(path.join(path.dirname(dmg), 'latest-mac.json'), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
}
