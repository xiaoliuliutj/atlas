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

## 产出

- 实体、调用边、文件解析状态
- 组件：`http_endpoint`、`rpc`（Kitex 服务端入口 + 客户端调用定向）、`db`、`mq`、`scheduler`
- 资源：`table`、`topic`
- `unresolved` 未解决项

依赖 `web-tree-sitter` + `tree-sitter-wasms`（WASM 版 Go 语法，无需本地编译）。
