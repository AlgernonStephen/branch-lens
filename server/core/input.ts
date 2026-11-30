export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

export function assertStringMap(value: unknown, field: string): asserts value is Record<string, string> {
    if (!isPlainObject(value) || Object.values(value).some(entry => typeof entry !== 'string')) {
        throw new Error(`${field} 必须是字符串键值对象`);
    }
}
