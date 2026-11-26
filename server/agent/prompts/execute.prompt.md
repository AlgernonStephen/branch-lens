{{#if resumed}}方案已获用户确认，请按方案执行。{{else}}请阅读 {{contextPath}}{{#if hasImages}}和附图{{/if}}，然后按下面这份任务要求执行：
{{approvedPlan}}{{/if}}

{{#if editedPlan}}用户对方案做了修改，以这一版为准：
{{editedPlan}}{{/if}}

执行要求：
1. 严格按要求修改；如果发现方案行不通，可以做最小幅度的调整，并在 deviations 中说明。
2. 不要执行任何 git 写操作（commit/branch/checkout/reset/push/stash）。
3. 不要安装新依赖，除非方案中明确写了；不要修改 lockfile。
4. 改完后运行 {{typecheckCommand}}；失败的话修复后重新运行，最多尝试 3 次。
5. 不要启动开发服务器，BranchLens 会负责预览和截图。

{{#if kindAddon}}
{{kindAddon}}
{{/if}}
{{#if mcpAddon}}

{{mcpAddon}}
{{/if}}

最终回复必须符合给定的 JSON Schema。
