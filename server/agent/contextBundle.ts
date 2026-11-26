import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { dataHome } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import { loadPromptTemplate, renderTemplate } from './prompts/loader.js';
import type {
    AgentTask,
    AnnotatedRegion,
    AnnotationResult,
    ChangedFileStat,
    PickedElement
} from '../types.js';

export interface ContextBundleInput {
    task: AgentTask;
    taskDir: string;
    worktreePath: string;
    sourceShortSha: string;
    framework: string;
    packageManager: string;
    devCommand: string;
    typecheckCommand: string;
    changedFiles: ChangedFileStat[];
    annotationCacheKey?: string;
}

export interface ContextBundleOutput {
    contextMdPath: string;
    worktreeContextMdPath: string;
    screenshots: string[];
    regions: AnnotatedRegion[];
}

function cropRegionPng(srcPng: PNG, region: AnnotatedRegion): Buffer {
    const x0 = Math.max(0, Math.min(srcPng.width - 1, Math.floor(region.box.x)));
    const y0 = Math.max(0, Math.min(srcPng.height - 1, Math.floor(region.box.y)));
    const maxW = Math.max(1, srcPng.width - x0);
    const maxH = Math.max(1, srcPng.height - y0);
    const width = Math.max(1, Math.min(maxW, Math.ceil(region.box.width)));
    const height = Math.max(1, Math.min(maxH, Math.ceil(region.box.height)));

    const dst = new PNG({ width, height });
    PNG.bitblt(srcPng, dst, x0, y0, width, height, 0, 0);
    return PNG.sync.write(dst);
}

function formatPickedElements(items: PickedElement[] | undefined) {
    return (items || []).map(item => ({
        ...item,
        stylesInline: Object.entries(item.styles || {})
            .map(([k, v]) => `${k}: ${v}`)
            .join('; ') || '无'
    }));
}

function formatRegions(regions: AnnotatedRegion[]) {
    return regions.map(r => ({
        ...r,
        relatedFiles: r.relatedFiles && r.relatedFiles.length > 0 ? r.relatedFiles.join('、') : '待定位',
        domHints: r.domHints && r.domHints.length > 0 ? r.domHints.join('；') : '无'
    }));
}

export async function generateContextBundle(input: ContextBundleInput): Promise<ContextBundleOutput> {
    const { task, taskDir, worktreePath } = input;
    await fs.mkdir(taskDir, { recursive: true });

    let regions: AnnotatedRegion[] = Array.isArray(task.context.regions) ? [...task.context.regions] : [];
    const screenshots: string[] = [];
    let route = task.context.route || '/';
    let viewport = task.context.viewport || { width: 1280, height: 800 };

    if (input.annotationCacheKey) {
        if (!/^[a-f0-9]{16}$/.test(input.annotationCacheKey)) {
            throw new HttpError(400, '无效的批注缓存标识（annotationCacheKey）');
        }
        const cacheDir = path.join(dataHome(), 'cache', task.repoHash, input.annotationCacheKey);
        let annotation: AnnotationResult;
        try {
            annotation = JSON.parse(await fs.readFile(path.join(cacheDir, 'result.json'), 'utf8')) as AnnotationResult;
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                throw new HttpError(404, `未找到对应的批注缓存（${input.annotationCacheKey}）`);
            }
            throw error;
        }

        if (!task.context.route && annotation.route) {
            route = annotation.route;
        }
        if (!task.context.viewport && annotation.viewport) {
            viewport = annotation.viewport;
        }
        if (regions.length === 0 && Array.isArray(annotation.regions)) {
            regions = [...annotation.regions];
        }

        // 从批注缓存复制 annotatedImageUrl 对应的文件（校验文件名防路径穿越）
        const rawFilename = annotation.annotatedImageUrl
            ? path.basename(annotation.annotatedImageUrl)
            : 'annotated.png';
        const allowedImage = ['annotated.png', 'target.png', 'base.png', 'diff.png'].includes(rawFilename)
            ? rawFilename
            : 'annotated.png';
        const srcImagePath = path.join(cacheDir, allowedImage);
        const beforePath = path.join(taskDir, 'before.png');
        const imgBuf = await fs.readFile(srcImagePath);
        await fs.writeFile(beforePath, imgBuf);
        screenshots.push(beforePath);

        if (regions.length > 0) {
            const parsedPng = PNG.sync.read(imgBuf);
            for (const region of regions) {
                const croppedBuf = cropRegionPng(parsedPng, region);
                const regionFile = path.join(taskDir, `region-${region.id}.png`);
                await fs.writeFile(regionFile, croppedBuf);
                screenshots.push(regionFile);
            }
        }
    }

    const changedFilesList = input.changedFiles.length > 0
        ? input.changedFiles
            .slice(0, 40)
            .map(f => `- \`${f.path}\`（+${f.additions} / -${f.deletions}）`)
            .join('\n')
        : '（当前分支相对主干暂无文件差异）';

    const template = await loadPromptTemplate('context.md');
    const rendered = renderTemplate(template, {
        taskId: task.id,
        title: task.title,
        sourceRef: task.sourceRef,
        sourceShortSha: input.sourceShortSha,
        framework: input.framework,
        packageManager: input.packageManager,
        devCommand: input.devCommand,
        instruction: task.instruction,
        route,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        regions: formatRegions(regions),
        pickedElements: formatPickedElements(task.context.pickedElements),
        compareWith: task.context.compareWith || '',
        changedFilesList,
        typecheckCommand: input.typecheckCommand
    });

    const contextMdPath = path.join(taskDir, 'context.md');
    await fs.writeFile(contextMdPath, rendered, 'utf8');

    // 同时写入 worktree 内的 .branch-lens-task/context.md 供 Codex 沙箱内直接阅读
    // （提交任务分支前会由 taskWorkspace 移除，绝不提交进用户仓库）
    const wtTaskDir = path.join(worktreePath, '.branch-lens-task');
    await fs.mkdir(wtTaskDir, { recursive: true });
    const worktreeContextMdPath = path.join(wtTaskDir, 'context.md');
    await fs.writeFile(worktreeContextMdPath, rendered, 'utf8');

    return {
        contextMdPath,
        worktreeContextMdPath,
        screenshots,
        regions
    };
}
