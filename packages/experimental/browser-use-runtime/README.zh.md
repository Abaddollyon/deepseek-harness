---
description: "在实验性浏览器提供方之间共享按 Session 管理的浏览器所有权与 MCP 激活。"
kind: "package-library"
---

# @deepseek-ai/dsh-experimental-browser-use-runtime

[English](README.md) | 中文

## 概述

浏览器提供方使用此库，在一个 Session 的多个轮次之间复用浏览器，并在该 Session 的运行时释放时关闭其资源。一个 Session 的操作按顺序运行，隔离的 Session 则可以独立推进。附加模式将一个外部浏览器保留给单个 Session。此库还连接提供方拥有的 MCP 服务器，并在 Session 首次模型请求前发现其工具；服务器进程可以等到 Session 首次浏览器调用时再启动。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

此公共实验性库是浏览器提供方的依赖。它没有插件入口或挂载配置。[浏览器操作服务](../../browser-use/browser-use/README.zh.md)保持独立于此库。

原生提供方从包根入口构造 `SessionResources`，提供资源获取与清理回调。调用向 `run()` 传递确切的实时 Agent；失效的所有者与独占附加的第二个所有者在获取资源前失败。取消资源获取等待不会终止初始化，同一 Session 的其他调用方仍可继续等待；释放 Session 会中止并等待该初始化结束。提供方将注册保留到 `dispose()` 完成。

所有权失败抛出 `BrowserSessionError`，与封闭的 `BROWSER_SESSION_ERROR_CODES` 列表一同导出：`BROWSER_OWNER_NOT_LIVE` 表示所有者失效或提供方正在释放，`BROWSER_LOCKED` 表示独占附加出现第二个所有者，`BROWSER_CLOSED` 表示操作因其 Session 的浏览器关闭而中断，`BROWSER_CLEANUP_FAILED` 表示 `dispose()` 失败，其 `cause` 是汇总各项关闭失败的 `AggregateError`，`BROWSER_FOREIGN_SESSION` 表示没有自己连接的 Session 发起了 MCP 调用，或者某个浏览器工具调用所用的定义并非由调用方 Session 自己的连接注册，例如子 Session 调用它从父级 Session 的浏览器继承的工具，无论处于哪种工具根注册表之下。取消等待且中止原因不是 `Error` 时，以带 `ABORTED` 代码的 `AbortError` 拒绝。

MCP 提供方使用 `@deepseek-ai/dsh-experimental-browser-use-runtime/mcp` 中的 `mountSessionMcp`，提供固定服务器名称、可执行文件、参数与所有权策略。挂载上下文必须提供 `workingDirectory`。获取连接时通过[工作目录服务](../../session/working-directory/README.zh.md)验证或恢复当前目录，并将其设为 MCP 服务器进程的初始目录。Session 后续选择其他目录时，保留的服务器继续使用该目录。辅助库在每个后续 Agent 的 `agent/created` 事件中等待一次有作用域的客户端启动与发现尝试。Agent 创建或恢复在发现完成后结束，随后才运行排队输入；成功的客户端跨轮次归该 Session 所有。

`serverStart` 决定每个 Session 的服务器进程何时启动。`activation` 在上述等待的启动过程中启动它。使用 `first-use` 时，首个启动服务器的 Session 记录该服务器的启动交换（协商、初始化与工具发现），之后的每个 Session 对相同请求接收已记录的响应，因此其激活无需进程即可声明相同的工具、指导与资源服务器。Session 自己的服务器在其首个其他请求时启动，通常是首次浏览器工具或资源调用，并使用激活时经验证的目录。服务器先接收已应答的请求，并须在该 Session 的工具调用超时内应答；否则该 Session 的连接关闭，该请求失败。若某个响应与记录不同，记录即被丢弃，下一个 Session 重新记录。重放的初始化声明支持工具列表变更通知，因此工具列表变化会让该 Session 的客户端重新列出工具；启动服务器的请求先到达服务器，调用服务器已不再列出的工具会以服务器的错误失败。记录进行期间激活的 Session 会等待记录完成。无法重放的已完成交换不会保留：服务器发送了自己的消息、某个请求未获应答，或没有 `initialize` 结果声明工具。此后每个 Session 在激活期间直接启动自己的服务器而无需等待，提供方记录一条警告。记录归提供方的本次激活所有。

附加连接被占用时，本次激活永久跳过启动，但其他工作继续运行。连接释放不会触发被跳过激活的重试；新创建或恢复的 Agent 可以获取连接。启动失败或取消会拒绝 Agent 创建或恢复，并触发包含客户端清理的创建回滚。由记录应答的 Session 在激活期间没有可失败的服务器启动；之后的启动失败会使触发它的请求失败，并关闭该 Session 的连接。服务器始终运行在 Host 上；若 Session 的 Agent preset 拥有另一个执行世界（例如 SSH 主机），它在 Host 的临时目录而非工作目录中启动。对这类 Session，启动失败改为让本次激活没有浏览器工具与说明，并记录一条注明该 Session 的警告。重连已禁用。加载或重新加载提供方只作用于后续的 Agent 激活。

调用方在等待 Agent 创建或恢复完成后，即可检查提示词组装和作用域工具定义。

指向此服务器的浏览器工具调用与资源请求使用同一队列，且要求调用 Session 自己拥有连接；没有调用方 Agent 的调用以 `ToolContextUnavailableError` 失败。其他 MCP 服务器仍可使用。没有所有权时会省略继承的服务器指导；共享服务器名称目录保留常规作用域行为。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部机制 — 点击展开</summary>

[资源管理器](src/index.ts)以实时 Agent 身份为所有权键，并将操作取消与所有者释放关联起来。每个资源只有一个获取 promise 和一个操作队列。获取失败时，仅在提供方回调回滚已获取资源后释放保留。

因释放而取消时，在 AgentHandle 等待空闲前开始资源清理。清理先关闭资源再等待运行中的操作，使连接清理能够中断不支持 abort 的上游 API。关闭失败会拒绝释放并保留所有权。Agent 作用域清理防止使用同一持久 id 恢复的 Session 继承之前的浏览器。

[MCP 辅助库](src/mcp.ts)在串行 `agent/created` 中建立连接；使用 `first-use` 时，客户端通过[启动传输](src/startup.ts)连接，它按提供方激活共享一份记录，并在服务进程上探测，而不使用单独的 SDK 探测进程；[AgentLoop](../../core/agent-loop/README.zh.md#understand-the-implementation)保留排队输入并负责创建回滚。提示词组装读取已初始化的目录。辅助库在资源清理期间保留提供方注册，并通过 [MCP 客户端](../../mcp/mcp-client/README.zh.md)处理传输、schema 发现、结果转换与持久图像接纳。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [浏览器操作](../../../docs/subsystems/browser-use.zh.md) — 提供方选择与 Session 所有权。
- [MCP 客户端](../../mcp/mcp-client/README.zh.md) — 发现、取消与结果接纳。
- [浏览器所有权决策](../../../.agents/notes/implemented/architecture/2026-09-12-browser-use-provider-registration.zh.md) — 仅注册名称的服务与资源生命周期。

-----

<a id="model-experience"></a>
## 模型体验

通过在模型请求组装前发现的提供方浏览器工具，以及[工作目录恢复](../../session/working-directory/README.zh.md)间接影响模型；提供方与 MCP 客户端拥有工具描述、schema、结果与图像行为，目录服务拥有目录上下文。

#### KV Cache 影响

发现的工具 schema 与提供方指导决定请求前缀变化；常规浏览器资源复用不改变这些 schema，已记录的启动响应会重现已启动服务器返回的 schema 与指导。目录恢复追加用户上下文，不替换系统提示词前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

提供方仍负责自己提供的浏览器操作。

- **MCP 激活** — 提供方不接管已有的活动 Agent；被占用的附加连接不会在本次激活中重试。
- **附加范围** — 独占所有权作用于一个资源管理器，不约束独立提供方、进程或外部浏览器客户端。
- **取消** — abort 信号与连接关闭无法撤销已交付的浏览器操作。同时忽略两者的上游操作可能延迟清理。
- **已记录的启动** — `first-use` 将首个 Session 的启动响应提供给之后的 Session，因此协商、初始化或工具列表依赖 Session 目录的服务器需要使用 `activation`，收到初始化前协议探测即退出的服务器同样需要。之后每个 Session 的首次浏览器调用需要等待其服务器启动。
- **恢复** — 关闭失败会保留所有权；此管理器不重试释放，也不从 Session 日志恢复浏览器状态。
- **共享宿主运行时** — profile 会把本包与 dsh 安装并排安装，因此 `@deepseek-ai/dsh-scope` 与 `@deepseek-ai/dsh-mcp-client` 保持为 peer 依赖。写成 `dependencies` 会再装一份 `dsh-scope`，它的作用域标记宿主注册表读不到：每个 Agent 的 MCP 工具都会注册到全局工具层，第二个 Agent 的创建随之失败。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
