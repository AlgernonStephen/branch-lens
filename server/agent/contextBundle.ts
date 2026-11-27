import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { dataHome } from '../store/configStore.js';
import { HttpError } from '../http/errors.js';
import { loadPromptTemplate, renderTemplate } from './prompts/loader.js';
import { sanitizePickedElements } from './pickedElement.js';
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
    repoPath?: string;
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
    screenshots: string[];
    regions: AnnotatedRegion[];
    pickedElements: PickedElement[];
    outOfBoundsRegionIds: number[];
}

export interface CropRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * 计算裁剪区域 `[x, x+w) ∩ [0, imgW)` 与 `[y, y+h) ∩ [0, imgH)`。
 * 交集为空时返回 null。
 */
export function computeCropRect(
    box: { x: number; y: number; width: number; height: number },
    imgWidth: number,
    imgHeight: number
): CropRect | null {
    if (
        !Number.isFinite(box.x)
        || !Number.isFinite(box.y)
        || !Number.isFinite(box.width)
        || !Number.isFinite(box.height)
        || box.width <= 0
        || box.height <= 0
        || imgWidth <= 0
        || imgHeight <= 0
    ) {
        return null;
    }
    const left = Math.max(0, Math.floor(box.x));
    const top = Math.max(0, Math.floor(box.y));
    const right = Math.min(imgWidth, Math.ceil(box.x + box.width));
    const bottom = Math.min(imgHeight, Math.ceil(box.y + box.height));
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) {
        return null;
    }
    return { x: left, y: top, width, height };
}

function cropRegionPng(srcPng: PNG, region: AnnotatedRegion): Buffer | null {
    const rect = computeCropRect(region.box, srcPng.width, srcPng.height);
    if (!rect) {
        return null;
    }
    const dst = new PNG({ width: rect.width, height: rect.height });
    PNG.bitblt(srcPng, dst, rect.x, rect.y, rect.width, rect.height, 0, 0);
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

function formatRegions(regions: AnnotatedRegion[], outOfBoundsIds: Set<number>) {
    return regions.map(r => ({
        ...r,
        cropNote: outOfBoundsIds.has(r.id) ? '区域超出截图范围' : '',
        relatedFiles: r.relatedFiles && r.relatedFiles.length > 0 ? r.relatedFiles.join('、') : '待定位',
        domHints: r.domHints && r.domHints.length > 0 ? r.domHints.join('；') : '无'
    }));
}

export async function generateContextBundle(input: ContextBundleInput): Promise<ContextBundleOutput> {
    const { task, taskDir } = input;
    await fs.mkdir(taskDir, { recursive: true });

    let regions: AnnotatedRegion[] = Array.isArray(task.context.regions) ? [...task.context.regions] : [];
    const screenshots: string[] = [];
    const outOfBoundsIds = new Set<number>();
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
                if (!croppedBuf) {
                    outOfBoundsIds.add(region.id);
                    continue;
                }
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

    // 严格按单一根校验：若任务工作树已存在，仅以 task.worktreePath 校验，严禁回退主仓库覆盖 worktree 的拒绝
    const validationRoot = typeof task.worktreePath === 'string' && task.worktreePath.trim()
        ? task.worktreePath.trim()
        : (typeof input.repoPath === 'string' && input.repoPath.trim() ? input.repoPath.trim() : '');
    const sanitizedPickedElements = await sanitizePickedElements(
        task.context.pickedElements,
        validationRoot ? [validationRoot] : []
    );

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
        hasImages: screenshots.length > 0,
        regions: formatRegions(regions, outOfBoundsIds),
        pickedElements: formatPickedElements(sanitizedPickedElements),
        compareWith: task.context.compareWith || '',
        changedFilesList,
        typecheckCommand: input.typecheckCommand
    });

    // context.md 只写在 BranchLens 数据目录（<taskDir>），绝不在用户 worktree 内写入任何临时文件
    const contextMdPath = path.join(taskDir, 'context.md');
    await fs.writeFile(contextMdPath, rendered, 'utf8');

    return {
        contextMdPath,
        screenshots,
        regions,
        pickedElements: sanitizedPickedElements,
        outOfBoundsRegionIds: [...outOfBoundsIds]
    };
}
