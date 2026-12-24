# 星图 Atlas · Go 外部语言适配器（v2）

把 Go 项目交给 Atlas 的「外部适配器协议」：子进程 stdout 每行一个 JSON，由 `atlas scan` 读入。
纯静态分析（tree-sitter AST + 符号解析），不调用任何模型。

## 用法

```bash
# 1) 安装依赖（一次性）
cd atlas-adapters/go
npm install

# 2) 在目标 Go 项目根目录初始化，编辑 .atlas/config.yaml，把适配器加到 adapters.external
atlas init
```

`.atlas/config.yaml`：

```yaml
adapters:
  external:
    - node E:/lhx/atlas/atlas-adapters/go/atlas-go.mjs
go:
  extraRoots:                    # 可选：go.work / replace 之外的本地模块目录（解析跨项目常量/路由前缀）
    - ../shared-proto
```

```bash
atlas scan     # 外部适配器在项目根执行，自动拿到 ATLAS_PROJECT
atlas serve    # 看板 http://127.0.0.1:47890/
```

## 架构（v2：索引 + 符号解析 + 可插拔适配器）

```
parsers/go.mjs        语法事实：实体/调用点 callSites（参数、接收者、链式调用、路径片段）
index.mjs             索引层：包/符号/类型/方法集/常量，模块图（go.mod / go.work / replace / extraRoots）
resolver.mjs          符号解析器：名字 + 作用域 + import + 类型；歧义保留候选，解析不了进 unresolved
adapters/             框架知识插件（自动加载 adapters/<类别>/*.mjs，新增组件只加文件）
  dataaccess/         gorm.mjs、xorm.mjs（按 import path/类型匹配，不看方法名字面量猜）
  route/              gin.mjs（gin/hertz）、echo.mjs、nethttp.mjs（net/http + 通用路由形状兜底）
  messaging/          kafka.mjs（kafka-go/sarama/rocketmq/本地封装）、registrar.mjs（自研订阅注册/AI 规则）
  entry/              cron.mjs（robfig/cron、gocron、调度注册封装）
analyzers/            通用分析器：routes / dataaccess / messaging / entries
```

- 实体分层仍按目录约定：handler/controller/router→ENTRY、service/usecase→APPLICATION、domain→DOMAIN、infrastructure/repository/dao/db/mq→INFRASTRUCTURE、pkg/common→SUPPORT
- 调用边：同包函数、import 包函数、receiver 方法、闭包回调（保持确定性打分）
- **符号解析**：handler/cron/consumer 绑定统一走 resolver——同包优先 → import 包 → 接收者类型方法集 → 包级变量初始化链（`api.Api.Info` 这类）→ 全局唯一候选；不唯一就 `ambiguous`，不按字母序瞎猜
- **路由前缀**：分组变量按包作用域共享（跨文件）；常量解析覆盖同 module 跨包、`go.work`/`replace`/`extraRoots` 指向的外部模块；解析不了的前缀以占位 `⟨prefix.API⟩` 保留在路径里，不会静默丢掉
- **数据访问**：ORM 适配器只提供方法语义；表名走通用 TableResolver（字面量/常量/`TableName()`/模型名兜底/原生 SQL），`q := db.Model(...)`、`tx := db.Begin()`、`s := e.NewSession()` 等链式变量可传播
- **消息**：按接收者类型来源匹配 MQ 适配器；项目内 facade（持有 MQ client 字段的结构体）自动继承；自研订阅注册函数可由 AI `rules[subscriptionRegistrar]` 标注后枚举调用点，未确认的注册调用进 unresolved 候选
- **定时/入口**：robfig/cron、gocron 按 import 来源识别；`AddJob(spec, jobVar)` 通过 methodHints（`Run`）解析 job struct；同包函数优先；调度注册封装（`AddTaskByFunc` 等）走通用注册形状识别

## 未解决项队列（unresolved）

解析不了的内容不会静默丢弃，输出 `{"type":"unresolved","data":{kind,file,line,expression,symbol?,candidates?,detail,...}}`，由 `atlas scan` 写入 `.atlas/facts/unresolved.jsonl` 并喂给 AI 摘要。

- `route_prefix`：未解析的路由前缀/常量（可用 `overrides.constants`、`go.work`/`replace`/`extraRoots` 或 AI patch 修正）
- `handler_binding`：歧义或无法绑定的 handler（候选列表在 `candidates`）
- `table_name` / `topic`：无法解析的表名 / topic
- `consumer_registration`：疑似订阅注册调用，未命中已知 MQ 适配器

## AI 规则与补丁

`.atlas/ai/annotations.json` 除 `packages/entities/components/resources/entries` 外新增：

```json
{
  "patches": [
    {"target": "go-http-xxxx", "attributes": {"path": "/api/v1/orders", "pathResolved": true},
     "implRefs": ["go:func:router/router.go#listOrders"], "entry": true, "reason": "外部 module 前缀已确认"}
  ],
  "rules": [
    {"kind": "subscriptionRegistrar", "symbol": "Broker.Register", "reason": "自研订阅注册函数"}
  ]
}
```

- `patches`：修正已有组件属性/绑定（优先级：人工 override > AI patch > 适配器）
- `rules`：符号级规则，Go 适配器启动时直接读取；`subscriptionRegistrar` 可用 `Type.Method`、`importPath.field` 或实体 id 匹配

## 人工 override（`.atlas/overrides.yaml`）

```yaml
constants:                                  # 外部常量/前缀映射（传给外部适配器）
  "example.com/shared/routeprefix.API": "/api/v1"
bindings:                                   # 入口 handler 绑定修正（componentId -> entityId）
  "go-http-xxxx": "go:func:router/router.go#listOrders"
components:                                 # 组件属性覆盖
  "go-http-xxxx":
    path: "/api/v1/orders"
```

## 项目约定（`.atlas/conventions.yaml`）

项目约定是 AI 层的输出、代码层的输入：一份可提交、可审核的数据文件，说明这个项目的注册、数据访问和分层长什么样。每条约定在扫描时统计命中数，写入 `.atlas/model/coverage.json`（不写回约定文件）。有约定时目录分层以约定为准，未覆盖的目录不再套内置规则。

```yaml
version: 1
project: openapi_robot
generatedBy: skill:atlas

layers:                                   # 目录先验（最长前缀）
  - {path: app/controller, layer: ENTRY}
  - {path: services, layer: APPLICATION}
symbolRules:                              # 按符号的例外，优先级最高
  - {symbol: "*.TableName", layer: INFRASTRUCTURE, role: table_model}

routes:
  - id: gin-controller
    handlerWrapper: {method: Response, handlerArg: 0}   # ctl.Response(ctl.x) → ctl.x
mounts:                                   # 注册方法在调用点拿到分组：完整路径 = 挂载前缀 + 本地路径
  - {id: ctl-router, method: "*.Router", prefixArg: 0}

dataAccess:
  - id: xorm
    receiverTypes: ["*xorm.Engine", "*xorm.Session"]
    facade:                               # 外部封装：源码不可见时给出返回类型
      - {symbol: "git.100tal.com/tal_udc_go/dbdao.GetDbInstance", returns: "*xorm.Engine", returnsImportPath: "github.com/go-xorm/xorm"}
    read: [Get, Find, Count]
    write: [Insert, Update, Delete, Exec]
    chain: [Table, Where, And, Or, In, ID, Limit, Order, Join, SQL, NewSession]
    chainResults:
      NewSession: {typeName: Session, raw: "*xorm.Session", importSource: "github.com/go-xorm/xorm"}
    tableFrom:
      - {method: Table, arg: 0}

messaging:
  producers:
    - {id: p, receiverTypes: ["*producer.Producer"], methods: [SendMessage]}
  consumers:
    - {id: worker, registrar: "git.100tal.com/tal_udc_go/worker.Worker.RegisterHandle", shape: map}   # map[topic]handler
    - {id: local, registrar: "insightkafka.RegisterLocal", shape: args, topicArg: 0, handlerArg: 1}

schedulers:
  - {id: cron, registrar: "github.com/robfig/cron/v3.AddFunc", scheduleArg: 0, handlerArg: 1, jobMethod: Run}

entries:                                  # 规则表达不了的入口，逐个列出
  - {kind: scheduler, name: AiQcMessages, handler: "cron/aiqc_messages.go#AiQcMessages.Run", schedule: "0 */5 * * *"}
```

- 符号写法：`Type.Method`、`importPath.field`、`importPath.Type.Method`、裸方法名；`*` 开头表示后缀匹配。类型写法：`Type`、`pkg.Type`、`*pkg.Type`。
- 约定生成的适配器与 `adapters/` 插件走同一条路，约定优先，同 id 时覆盖内置插件。
- 没有声明包装时，调用参数里恰好只有一个能解析成可调用体，也会拆包（置信度略低）。
- `entries` 的 handler 可以写完整实体 id、`path#Recv.Method` 或 `path#Func`；找不到时进 unresolved。
- 内置框架插件（`adapters/`）目前仍是代码，尚未改成同一 schema 的内置约定。

## 项目差异脚本（`.atlas/adapters/*.mjs`）

约定表达不了的转换由脚本做。脚本只做归一化（把项目写法转成约定和内置插件认识的事实），不做抽取；约定优先于脚本。

```js
export default {
  apiVersion: 1,
  id: 'holder-db',
  rootType(site, api) { /* 链根类型：返回 { typeName, importSource }、raw 类型字符串或 null */ },
  unwrapHandler(arg, api) { /* handler 拆包：返回真正的 handler 参数 */ },
  modelTableName(spec, api) { /* 模型 → 表名：返回字符串或 null */ },
}
```

- 脚本不能 import；在只读沙箱里执行（没有文件、网络、进程接口），每次钩子调用 200ms 超时。沙箱防的是写错，脚本要经人审核后提交。
- `rootType` 优先于解析器：解析器认不出的链根（比如方法调用 `h.db()` 的返回类型）由脚本给出。
- 脚本抛异常或超时不会中断扫描，记进 unresolved（`script_error`）。
- 覆盖度按调用点（文件:行）去重，约定和脚本的命中数写入 `.atlas/model/coverage.json`。

## 候选聚类与外部依赖

- 没被约定 / 插件 / 脚本认领的数据访问、注册形状，按形状归并成候选写进 unresolved（`kind: candidate`，带 `shape`、数量、样本）。
- 模块外的包级调用（第三方库、内部库）变成外部实体（`kind: external`，`role: external_library`）并连调用边，不进业务流。
- 出站 HTTP 调用（resty 链、URL 字面量）变成 `external_service` 组件，业务流里折叠显示；HTTP 客户端链不会被当成路由。

## 适配包核对（`atlas check`）

```bash
atlas check --json                                   # 预期命中数、夹具、未处理项、审核轮次
atlas check --record veto --note "..."               # 审核者驳回（最多一次）
atlas check --record pass --mark-unhandled           # 第二次放行，并标出未处理成功的形状
```

| 文件 | 内容 |
|---|---|
| `.atlas/expectations.yaml` | 每条约定 / 脚本的 `kind`、`id`、`expectHits` 和依据 |
| `.atlas/adapters/fixtures.json` | 夹具：真实调用点（`file`、`line`）加期望（`kind`、`table`、`handler`、`path`…） |
| `.atlas/review.json` | 审核记录（`pass` / `veto`） |
| `.atlas/unhandled.json`、`.atlas/unhandled.md` | 第二次放行时标出的未处理形状 |

预期与实际不一致或夹具失败时 `atlas check` 以非零码退出。流程见 `skills/atlas/SKILL.md`。

## 产出

- 实体、调用边、文件解析状态
- 组件：`http_endpoint`、`rpc`（Kitex 服务端入口 + 客户端调用定向）、`db`、`mq`、`scheduler`
- 资源：`table`、`topic`
- `unresolved` 未解决项

依赖 `web-tree-sitter` + `tree-sitter-wasms`（WASM 版 Go 语法，无需本地编译）。
