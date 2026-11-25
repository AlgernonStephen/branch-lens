# BranchLens（枝镜）项目协作说明

本项目采用 **Antigravity + Codex 协作开发模式**：

- **Codex 负责**：`server/` 目录下的完整 Node.js + TypeScript 后端实现与后端单元测试。
- **Antigravity 负责**：统筹架构、类型契约、`web/` 全中文前端工作台、后端代码审核与端到端实测。

## 核心文档
- 完整后端规格说明书：`docs/BACKEND_SPEC.md`
- 前后端共享类型契约：`server/types.ts`（请严格遵循，勿破坏已定义类型签名）

## 协作边界
1. 请将所有后端逻辑与测试写在 `server/` 目录下，不要修改 `web/` 目录。
2. 所有面向用户的状态信息、报错和提示文案均使用简体中文。
3. 所有数据存储遵循 `BRANCH_LENS_HOME` 环境变量（默认 `~/.branch-lens`），测试时请使用临时目录，勿污染宿主目录。
4. 完成后运行 `npm run typecheck` 和 `npm test` 确认全部通过。
