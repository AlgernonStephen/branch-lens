import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { appBytes, appLimit, bundleId, checkSize, dmgLimit, writeUpdateMetadata } from './artifacts.mjs';

const exec = promisify(execFile);
const desktop = path.resolve(import.meta.dirname, '..');
const dist = path.join(desktop, 'dist');
const release = path.join(desktop, 'release');
const sdkCache = path.join(dist, 'swift-module-cache');
const { version } = JSON.parse(await readFile(path.join(desktop, 'package.json'), 'utf8'));
const executable = path.join(dist, 'BranchLens');

async function compile(typecheck = false) {
    const sources = path.join(desktop, 'macos', 'Sources');
    await mkdir(dist, { recursive: true });
    const versionSource = path.join(dist, 'BuildInfo.generated.swift');
    await writeFile(versionSource, `enum BuildInfo { static let version = "${version}" }\n`);
    await exec('/usr/bin/swiftc', [
        '-swift-version', '6', '-target', 'arm64-apple-macos13.0', '-module-cache-path', sdkCache,
        ...(typecheck ? ['-typecheck'] : ['-O', '-o', executable]),
        ...(await readdir(sources)).filter(name => name.endsWith('.swift')).map(name => path.join(sources, name)),
        versionSource
    ]);
}

function bundlePlist() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key><string>${bundleId}</string>
    <key>CFBundleName</key><string>BranchLens</string>
    <key>CFBundleDisplayName</key><string>枝镜</string>
    <key>CFBundleExecutable</key><string>BranchLens</string>
    <key>CFBundleShortVersionString</key><string>${version}</string>
    <key>CFBundleVersion</key><string>${version}</string>
    <key>CFBundleIconFile</key><string>icon.icns</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>LSMinimumSystemVersion</key><string>13.0</string>
    <key>LSUIElement</key><false/>
    <key>CFBundleDocumentTypes</key>
    <array><dict>
        <key>CFBundleTypeName</key><string>Git 项目文件夹</string>
        <key>CFBundleTypeRole</key><string>Viewer</string>
        <key>LSHandlerRank</key><string>Alternate</string>
        <key>LSItemContentTypes</key><array><string>public.folder</string></array>
    </dict></array>
</dict>
</plist>
`;
}

async function createDmg(staging, dmg, scratch) {
    const hdiutil = '/usr/bin/hdiutil';
    const options = { env: { ...process.env, LC_ALL: 'C' } };
    try {
        await exec(hdiutil, ['create', '-volname', 'BranchLens', '-srcfolder', staging, '-ov', '-format', 'UDZO', dmg], options);
    } catch (error) {
        // DiskArbitration 不可用的构建会话仍可用 Apple 的纯文件模式生成同格式映像。
        if (!/device not configured|设备未配置/i.test(error.stderr ?? '')) throw error;
        console.log('磁盘仲裁不可用，改用 hdiutil 文件模式生成 UDZO 安装包。');
        const hybrid = path.join(scratch, 'BranchLens-hfs.dmg');
        await exec(hdiutil, ['makehybrid', '-hfs', '-hfs-volume-name', 'BranchLens', '-o', hybrid, staging], options);
        await exec(hdiutil, ['convert', hybrid, '-format', 'UDZO', '-o', dmg], options);
    }
}

async function packageMac() {
    await compile();
    const runtime = path.join(dist, 'runtime');
    for (const name of ['cli.js', 'cpuWorker.js', 'prompts', 'web', 'node_modules/playwright-core/package.json']) {
        try {
            await stat(path.join(runtime, name));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            throw new Error(`打包资源缺少 ${name}，请先在仓库根目录执行 npm run build`);
        }
    }
    await mkdir(release, { recursive: true });
    const scratch = await mkdtemp(path.join(release, '.package-'));
    try {
        const staging = path.join(scratch, 'image');
        const app = path.join(staging, 'BranchLens.app');
        const contents = path.join(app, 'Contents');
        await mkdir(path.join(contents, 'MacOS'), { recursive: true });
        await cp(runtime, path.join(contents, 'Resources'), { recursive: true, verbatimSymlinks: true });
        for (const icon of ['icon.icns', 'trayTemplate.png', 'trayTemplate@2x.png']) {
            await cp(path.join(desktop, 'build', icon), path.join(contents, 'Resources', icon));
        }
        await cp(executable, path.join(contents, 'MacOS', 'BranchLens'));
        await writeFile(path.join(contents, 'Info.plist'), bundlePlist());
        await exec('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app]);
        checkSize('BranchLens.app', await appBytes(app), appLimit);

        await symlink('/Applications', path.join(staging, 'Applications'));
        const filename = `BranchLens-${version}-arm64.dmg`;
        const dmg = path.join(scratch, filename);
        await createDmg(staging, dmg, scratch);
        checkSize(filename, (await stat(dmg)).size, dmgLimit);
        const { sha256 } = await writeUpdateMetadata(dmg, version);

        const appOutput = path.join(release, 'mac-arm64', 'BranchLens.app');
        await mkdir(path.dirname(appOutput), { recursive: true });
        await rm(appOutput, { recursive: true, force: true });
        await rename(app, appOutput);
        for (const name of [filename, `${filename}.sha256`, 'latest-mac.json']) {
            await rename(path.join(scratch, name), path.join(release, name));
        }
        console.log(`SHA-256：${sha256}`);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
}

try {
    if (process.platform !== 'darwin') throw new Error('枝镜原生桌面端必须在 macOS 上构建');
    switch (process.argv[2]) {
        case 'mac': await packageMac(); break;
        case 'build': await compile(); break;
        case 'typecheck': await compile(true); break;
        default: throw new Error('用法：node scripts/package.mjs build|typecheck|mac');
    }
} catch (error) {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode = 1;
}
