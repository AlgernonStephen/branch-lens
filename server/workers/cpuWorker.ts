import { parentPort } from 'node:worker_threads';
import { asBuffer } from './cpuPool.js';
import type { DomElement } from '../ai/capture.js';
import type { diffRegions } from '../ai/diffRegions.js';
import type { CropRect } from '../agent/contextBundle.js';
import type { analyzeStaticRoutes } from '../git/routeFinder.js';

interface CpuRequests {
    diffRegions: { base: Uint8Array; target: Uint8Array; baseDom: DomElement[]; targetDom: DomElement[] };
    cropRegions: { image: Uint8Array; regions: Array<{ id: number; box: CropRect }> };
    analyzeRoutes: { repo: string; ref: string; directory?: string; useTypeScript: boolean };
}

interface CpuResults {
    diffRegions: Omit<ReturnType<typeof diffRegions>, 'diffData' | 'diffPng' | 'annotatedPng' | 'basePng' | 'targetPng'>
        & { diffData: Uint8Array; diffPng: Uint8Array; annotatedPng: Uint8Array }
        & ({ sameSize: true } | { sameSize: false; basePng: Uint8Array; targetPng: Uint8Array });
    cropRegions: { cropped: Array<{ id: number; png: Uint8Array }>; outOfBoundsIds: number[] };
    analyzeRoutes: Awaited<ReturnType<typeof analyzeStaticRoutes>>;
}

export type CpuOperation = keyof CpuRequests;
export type CpuRequest<K extends CpuOperation = CpuOperation> = {
    [Kind in K]: { kind: Kind } & CpuRequests[Kind];
}[K];
export type CpuResult<K extends CpuOperation> = CpuResults[K];
export type CpuReply = { ready: true } | { result: CpuResults[CpuOperation] } | { error: Error };

async function execute(request: CpuRequest, transfer: Set<ArrayBuffer>): Promise<CpuResults[CpuOperation]> {
    const move = (bytes: Buffer): Uint8Array => {
        const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer
            ? bytes : new Uint8Array(bytes);
        transfer.add(view.buffer as ArrayBuffer);
        return view;
    };
    switch (request.kind) {
        case 'diffRegions': {
            const { diffRegions } = await import('../ai/diffRegions.js');
            const base = asBuffer(request.base), target = asBuffer(request.target);
            const { diffData, diffPng, annotatedPng, basePng, targetPng, ...stats } =
                diffRegions(base, target, request.baseDom, request.targetDom);
            const output = { ...stats, diffData: move(diffData), diffPng: move(diffPng), annotatedPng: move(annotatedPng) };
            return basePng === base ? { ...output, sameSize: true }
                : { ...output, sameSize: false, basePng: move(basePng), targetPng: move(targetPng) };
        }
        case 'cropRegions': {
            const { cropRegionsPngSync } = await import('../agent/contextBundle.js');
            const { cropped, outOfBoundsIds } = cropRegionsPngSync(asBuffer(request.image), request.regions);
            return { cropped: cropped.map(({ id, png }) => ({ id, png: move(png) })), outOfBoundsIds };
        }
        case 'analyzeRoutes': {
            const { analyzeStaticRoutes } = await import('../git/routeFinder.js');
            return analyzeStaticRoutes(request.repo, request.ref, request.directory, request.useTypeScript ? undefined : null);
        }
    }
}

if (parentPort) {
    const port = parentPort;
    port.on('message', async (request: CpuRequest) => {
        try {
            const transfer = new Set<ArrayBuffer>();
            const result = await execute(request, transfer);
            port.postMessage({ result } satisfies CpuReply, [...transfer]);
        } catch (error) {
            port.postMessage({ error } satisfies { error: unknown });
        }
    });
    port.postMessage({ ready: true } satisfies CpuReply);
}
