import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const DEFAULT_MAX_COMMIT_GRAPH_NODES = 50_000;

function popcount(word: number) {
    word -= (word >>> 1) & 0x55555555;
    word = (word & 0x33333333) + ((word >>> 2) & 0x33333333);
    return Math.imul((word + (word >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export class CommitGraph {
    private readonly shaToId: Map<string, number>;
    private readonly idToSha: string[];
    private readonly parents: number[][];
    private readonly ancestors = new Map<number, Uint32Array>();

    constructor(rows: string[][]) {
        this.idToSha = rows.map(([sha]) => sha);
        this.shaToId = new Map(this.idToSha.map((sha, id) => [sha, id]));
        this.parents = rows.map(([, ...parents]) => parents.map(sha => this.shaToId.get(sha)!));
    }

    has(sha: string) {
        return this.shaToId.has(sha);
    }

    private getAncestors(id: number): Uint32Array {
        const cached = this.ancestors.get(id);
        if (cached) return cached;
        const bits = new Uint32Array(Math.ceil(this.parents.length / 32));
        const pending = [id];
        bits[id >>> 5] |= 1 << (id & 31);
        while (pending.length) {
            for (const parent of this.parents[pending.pop()!]) {
                const word = parent >>> 5;
                const mask = 1 << (parent & 31);
                if (bits[word] & mask) continue;
                bits[word] |= mask;
                pending.push(parent);
            }
        }
        this.ancestors.set(id, bits);
        return bits;
    }

    isAncestor(ancestorSha: string, descendantSha: string) {
        if (ancestorSha === descendantSha) return true;
        const ancestor = this.shaToId.get(ancestorSha);
        const descendant = this.shaToId.get(descendantSha);
        return ancestor !== undefined && descendant !== undefined &&
            (this.getAncestors(descendant)[ancestor >>> 5] & (1 << (ancestor & 31))) !== 0;
    }

    leftRightCount(leftSha: string, rightSha: string) {
        const left = this.getAncestors(this.shaToId.get(leftSha)!);
        const right = this.getAncestors(this.shaToId.get(rightSha)!);
        let behind = 0, ahead = 0;
        for (let i = 0; i < left.length; i++) {
            behind += popcount(left[i] & ~right[i]);
            ahead += popcount(right[i] & ~left[i]);
        }
        return { behind, ahead };
    }

    countExclusive(fromSha: string, toSha: string) {
        const from = this.getAncestors(this.shaToId.get(fromSha)!);
        const to = this.getAncestors(this.shaToId.get(toSha)!);
        let count = 0;
        for (let i = 0; i < to.length; i++) count += popcount(to[i] & ~from[i]);
        return count;
    }

    mergeBase(leftSha: string, rightSha: string): string {
        return this.mergeBases(leftSha, rightSha)[0] ?? '';
    }

    mergeBases(leftSha: string, rightSha: string): string[] {
        if (this.isAncestor(leftSha, rightSha)) return [leftSha];
        if (this.isAncestor(rightSha, leftSha)) return [rightSha];
        const left = this.getAncestors(this.shaToId.get(leftSha)!);
        const right = this.getAncestors(this.shaToId.get(rightSha)!);
        const common = left.map((word, i) => word & right[i]);
        const maximal = common.slice();
        for (let i = 0; i < common.length; i++) {
            for (let word = common[i]; word; word &= word - 1) {
                const id = i * 32 + 31 - Math.clz32(word & -word);
                for (const parent of this.parents[id]) maximal[parent >>> 5] &= ~(1 << (parent & 31));
            }
        }
        const bases: string[] = [];
        for (let i = 0; i < maximal.length; i++) {
            for (let word = maximal[i]; word; word &= word - 1) {
                bases.push(this.idToSha[i * 32 + 31 - Math.clz32(word & -word)]);
            }
        }
        return bases;
    }
}

export async function loadCommitGraph(
    repo: string, { maxCommits = DEFAULT_MAX_COMMIT_GRAPH_NODES }: { maxCommits?: number } = {}
): Promise<CommitGraph | null> {
    try {
        const { stdout } = await exec('git', ['-C', repo, 'rev-list', '--parents', '--branches', '--topo-order'], { maxBuffer: 64 * 1024 * 1024 });
        const lines = stdout.trimEnd().split('\n').filter(Boolean);
        if (lines.length > maxCommits) return null;
        return new CommitGraph(lines.map(line => line.split(' ')));
    } catch {
        return null;
    }
}
