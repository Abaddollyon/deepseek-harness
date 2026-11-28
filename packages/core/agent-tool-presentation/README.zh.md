---
description: "面向用户与维护者的 agent（智能体）平面呈现选择器说明，用于选择、配置或调试 agent preset 的模型看到其工具的哪种形态。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-tool-presentation

[English](README.md) | 中文

> **`mode` 已弃用：** 新配置请直接挂载 `@deepseek-ai/dsh-tool-registry-native` 或 `@deepseek-ai/dsh-tool-registry-ptc`。现有配置仍受支持。迁移时，用对应的根注册表条目替代 `config.mode`，本条目只保留 `defer`；不要在同一作用域以两种方式选择根注册表。`defer` 未弃用。

## 概述

现有 [agent preset](../../preset/agent-preset-registry/README.zh.md) 可以继续使用 `dsh-agent-tool-presentation`，选择模型看到全部原生工具 schema，还是只有带生成 SDK 的 `run_code`。每个 preset 可独立选择，因此 native 与 PTC agent 可以共享同一进程，而不共享工具目录。选择 `ptc` 需要兼容的 PTC 运行时。preset 也可以用 `defer` 只列出工具名称，模型再通过 `tool_search` 展开。这一行必须设置 `mode`、`defer` 或两者；省略本包则沿用部署默认值。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

把这一行加入 agent preset，以固定每个加入该 preset 的 agent 看到其工具的方式。`native` 以函数定义的形式呈现每个可见工具 schema；`ptc` 只呈现 `run_code` 传输、一份生成的 SDK 以及「只有 `run_code` 可被直接调用」这条规则。未作声明的 agent 使用组合中挂载的最近根注册表。

### 把这一行加入 preset

```yaml
- name: '@deepseek-ai/dsh-agent-tool-presentation'
  config:
    mode: ptc
    defer:
      include: ['mcp__*', 'cua_driver_native__*']
      exclude: []
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mode` | 继承的根注册表 | `native`——每个 schema；`ptc`——`run_code` 加生成 SDK |
| `defer` | 部署默认值 | 只列名称的工具：带 `*` 通配的 `include` 与 `exclude` 名称模式，与 [`dsh-tools`](../tools/README.zh.md#defer-tool-declarations) 那一行相同 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-tool-presentation)是每个受支持字段的穷尽式真源。两个字段都未设置的行会在挂载时失败，因为不带这一行的 preset 已经继承部署默认值。

### PTC 模式需要什么

选择 `ptc` 需要已组合的 PTC 运行时（`ctx.ptcRuntime`）报告 `language: 'typescript'`；[`dsh-ptc-runtime-node`](../../ptc-runtime/ptc-runtime-node/README.zh.md)提供已发布的提供方。运行时可用后，PTC 子插件保持选中，并在提示词组装与执行时拒绝不支持的语言，不回落到继承的根注册表。在运行时首次可用之前，此兼容选择器会让继承的根注册表保持生效。若需要在 preset 激活时拒绝缺少运行时的配置，请直接挂载 `dsh-tool-registry-ptc`。

### 每个 agent 只声明一次呈现方式

一个 agent 只声明一次呈现方式和一次延迟策略。同一份组装里对其中任一项的第二次声明会被拒绝而不是合并：对「模型看到哪种形态」给出两个答案是矛盾，不是覆盖。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释该包如何实现上述行为；可观察约定已在[使用本包](#use-this-package)中完整说明。

### 设计理念

工具注册表搬不进 preset：它的消费方全在宿主平面——agent loop（智能体循环）从它捕获每个步骤的工具，API proxy 读它的展示转换器，每个工具插件都往里注册——而一个服务只有在所有消费方一起下沉时才能下沉。preset 能拥有的是这份注册表的呈现方式。`ctx.tools.setRoot()` 为挂载作用域安装一个根注册表，而挂载作用域就是 preset 的常驻挂载，因此该选择覆盖每个加入该 preset 的 agent，一个 PTC mode preset 可以与多个 native preset 同进程并存。每个组合一行，而不是每个会话一行。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`mode` 与 `defer` 配置、把 `ctx.tools.deferAs` 与所选根注册表插件接到挂载作用域的 `apply` |

### 行为说明

`defer` 立即生效。`deferAs` 本身就是 effect，因此该声明随这一行撤销，无需第二个包装层拥有它。选中的子插件在所需服务可用时安装其根注册表。安装后，卸载子插件或其运行时会使选中的根注册表不可用，直到安装了替代根注册表；调用不会回退到继承的根注册表。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级约定对大多数消费方已经足够；需要周边领域时再阅读以下页面。

- [tools 包](../tools/README.zh.md)——作用域注册表与根注册表选择 API。
- [agent-presets 包](../../preset/agent-preset-registry/README.zh.md)——preset 如何组合 agent 及其常驻挂载。
- [Node ptc-runtime 包](../../ptc-runtime/ptc-runtime-node/README.zh.md)——PTC 模式所需的 TypeScript 运行时。
- [历史PTC mode 执行器塌缩 note](../../../.agents/notes/archived/bug-fix/2026-08-07-ptc-executor-collapse.md)——通告面与可调用面为何保持一致。
- [core 分组地图](../README.zh.md)——core 各包如何组合。

-----

<a id="model-experience"></a>
## 模型体验

通过它挂载的根注册表与在 `dsh-tools` 中配置的延迟策略间接影响——这一行只配置 `dsh-tools` 及其根注册表拥有的投影，本身不注册任何提示词、schema 或结果。

#### KV Cache 影响

没有直接的失效影响；呈现方式在 agent 组装时即固定，因此其请求前缀在该会话的整个生命周期内保持稳定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明这一行何时需要特别留意。它们是当前包约束，不是任务积压。

- **运行时仍在宿主平面**——preset 可以选择 PTC mode，却无法自带它所需的 TypeScript 运行时；在部署提供运行时之前，PTC 选择会保持等待状态。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
