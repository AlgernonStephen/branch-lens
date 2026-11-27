# BranchLens 任务 #{{taskId}}：{{title}}

## 你的工作环境
- 当前目录是一个**独立的临时 worktree**，基于分支 `{{sourceRef}}`（{{sourceShortSha}}）。
- 框架：{{framework}}；包管理器：{{packageManager}}；开发命令：`{{devCommand}}`。
- 你可以自由修改此目录内的文件。**不要**执行 git commit / branch / checkout / push / reset，版本管理由 BranchLens 负责。

## 用户的要求
{{instruction}}

## 视觉上下文
- 页面路由：`{{route}}`，视口：{{viewportWidth}}×{{viewportHeight}}
{{#if hasImages}}- 附图 1 为标注后的整页截图（编号框对应下面的区域），之后的附图依次为各区域的裁剪图。
{{/if}}
{{#each regions}}
### 区域 {{id}}：{{title}}（{{category}}）
- 位置：x={{box.x}}, y={{box.y}}, w={{box.width}}, h={{box.height}}
- 描述：{{description}}
{{#if beforeDesc}}- 改前：{{beforeDesc}}
{{/if}}{{#if afterDesc}}- 改后：{{afterDesc}}
{{/if}}{{#if cropNote}}- 裁剪说明：{{cropNote}}
{{/if}}- 可能相关的文件：{{relatedFiles}}
- DOM 线索：{{domHints}}
{{/each}}

{{#each pickedElements}}
### 用户点选的元素 {{@index}}
- 选择器：`{{selector}}`
{{#if elementRoute}}- 所在路由：`{{elementRoute}}`
{{/if}}- 元素路径：`{{domPath}}`
{{#if text}}- 文本摘要：{{text}}
{{/if}}- 源码位置：{{#if source}}`{{source.file}}:{{source.line}}{{#if source.column}}:{{source.column}}{{/if}}`{{#if source.component}}（组件 {{source.component}}）{{/if}}{{else}}未定位到，请根据选择器和样式自行查找{{/if}}
- 关键计算样式：{{stylesInline}}
{{/each}}

{{#if compareWith}}
## 参考
请参考分支 `{{compareWith}}` 中相同位置的实现或样式（可以用 `git show {{compareWith}}:<path>` 查看文件内容，只读）。
{{/if}}

## 该分支相对主干改过的文件（供定位参考）
{{changedFilesList}}

## 验收标准
1. 只改动和上述区域相关的部分，**不要**顺带重构无关代码，也不要改变其他页面的视觉表现。
2. 改完后运行 `{{typecheckCommand}}`（如果存在），必须通过。
3. 完成后 BranchLens 会自动截图，和改前做视觉对比：区域内应该出现预期的变化，区域外应该保持不变。
