BranchLens 对你的修改做了视觉验收，结果如下（附图依次为：改前、改后、差异热力图）：

- 验收结论：{{passedText}}
- 命中的目标区域：{{hitRegionsText}}
{{#if sideEffects}}
- ⚠️ 目标区域以外出现了非预期的变化：
{{#each sideEffects}}  - {{title}}：位置 ({{box.x}},{{box.y}},{{box.width}}×{{box.height}})，变化占比 {{diffRatioPct}}%，{{description}}
{{/each}}
{{/if}}
{{#if otherRoutes}}- 受影响的其他路由：{{otherRoutes}}
{{/if}}

{{#if userMessage}}用户补充说明：
{{userMessage}}
{{/if}}

请在当前目录继续修改：保留已经达成的效果，消除非预期的变化。要求与之前相同（不做 git 写操作，改完运行 {{typecheckCommand}}）。
{{#if mcpAddon}}
{{mcpAddon}}
{{/if}}
最终回复必须符合给定的 JSON Schema。
