import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import builder from 'electron-builder';

const { Arch, build, Platform } = builder;
const { version: electronVersion } = createRequire(import.meta.url)('electron/package.json');
const mac = process.argv[2] === 'mac';
const targets = mac ? Platform.MAC.createTarget('dmg', Arch.arm64) : Platform.WINDOWS.createTarget('nsis', Arch.x64);
const config = {
    extends: './electron-builder.yml',
    electronVersion,
    ...(mac && !existsSync('build/icon.icns') ? { mac: { icon: 'build/icon.png' } } : {})
};

await build({ targets, config, publish: 'never' });
