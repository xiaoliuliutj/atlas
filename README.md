# 星图 Atlas

> 北极星 Polaris 体系下的 **AI 外接上下文库**（Demo v0.1）。
> 依附项目的即插即用分析器：一个 fat jar + 项目内 `.atlas/` 目录，扫描 Java / Spring 项目，并通过外部适配器支持 Go 项目，产出结构 / 层 / 通用组件 / 业务流 / 证据，并通过 HTTP 与 MCP（stdio）提供给任意 AI 客户端。
> 独立于 Jarvis：核心为纯 JVM（JDK 17+），不上传任何代码；Go 外部适配器需要本机 Node（见「Go 项目」一节）。

## 快速开始

```bash
# 构建（JDK 17+）
mvn -DskipTests package          # 产物: atlas-cli/target/atlas.jar

# 在任意 Java 项目根目录
atlas init                       # 生成 .atlas/config.yaml + overrides.yaml
atlas scan                       # 扫描并生成 .atlas/model/{graph.json,flows.json}
atlas flows list                 # 列出业务流
atlas flows show <id[,id2]>      # 单条 / 多条（并集）业务流详情
atlas node <id>                  # 节点（实体/组件）详情
atlas serve                      # 本地 HTTP API + 只读看板：http://127.0.0.1:47890/
atlas mcp                        # MCP stdio 服务（AI 客户端直接接入）
atlas annotate                   # AI 语义层：生成 .atlas/ai/annotations.json（scan 时自动合并）
```

## 分层架构（语言无关为核心，语言/语义适配下沉）

```
驱动层        CLI（init / scan / annotate / flows / node / serve / mcp）
查询暴露层    AtlasService · HTTP API · MCP · 看板
核心推导层    图模型 · 业务流推导 · 跨服务映射 · 层解析（只认契约）· 标注合并
语义层（AI）  atlas-ai：包/实体语义标注 · 额外组件/资源/入口 · 歧义消解（可选、可缓存）
适配层（代码）atlas-lang-java + atlas-spring · atlas-adapters/go · 外部 JSONL 协议（语言专属规则都在这里）
契约层        atlas-spi：Entity/Edge/Component/Resource/Entry/Evidence/Layer/FlowRole（无语言概念）
存储层        atlas-store：.atlas/ facts(适配器) · ai/(AI 标注) · config/overrides(人) · model(结果)
```

- **契约层**只认通用字段：实体带 `kind` + `layer` + `flowRole`（`callable` 可调用体参与业务流 / `type` / `value` / `trivial`）；核心层不出现 java/go/spring/gorm 等语言概念
- **代码适配层**：`LanguageAdapter.classify` 由各语言自己实现默认分层/流程角色（Java 的注解/包名规则在 `atlas-lang-java/JavaLayerProfile`，Go 的目录约定规则在 `atlas-adapters/go`），核心只做兜底与 overrides
- **AI 语义层** `atlas-ai`：读语言无关的「包级摘要」（含 `unresolved` 未解决项队列），输出契约风格的 `AiAnnotations`（包/实体 layer、flowRole、额外组件/资源/入口、组件补丁 `patches`、符号级规则 `rules`，带 reason/置信度），写 `.atlas/ai/annotations.json`；`scan` 自动应用。合并优先级：**人工 overrides > AI 标注 > 适配器默认 > UNCLASSIFIED**
  - `atlas annotate --provider openai`：OpenAI 兼容 Chat Completions（`config.yaml` 的 `ai.baseUrl/model/apiKeyEnv`，密钥只从环境变量读）
  - `atlas annotate --provider file:<path>`：离线/已审核标注（demo 与测试用）
  - `patches` 可修正已有组件属性/绑定并提升为入口；`rules`（如 `subscriptionRegistrar`）供语言适配器消费
  - schema 轻量校验（层枚举、实体引用、组件/入口引用、patch/rule 字段），校验告警打印但不硬失败

无 jar 时可用 `bin/atlas` / `bin/atlas.cmd`（自动指向 `atlas-cli/target/atlas.jar`，并强制 UTF-8 输出）。

### Go 项目

Go 走「外部适配器」通道（纯静态代码分析，基于 tree-sitter，不调用任何模型），适配器脚本在 `atlas-adapters/go/`：

```bash
# 1) 一次性安装适配器依赖（Node + web-tree-sitter WASM）
cd atlas-adapters/go && npm install

# 2) 目标 Go 项目根目录初始化，并编辑 .atlas/config.yaml 加上适配器命令
atlas init
```

```yaml
adapters:
  external:
    - node E:/lhx/atlas/atlas-adapters/go/atlas-go.mjs
```

```bash
atlas scan     # 扫描并生成业务流
atlas serve    # 看板 http://127.0.0.1:47890/
```

Go 适配器（v2）采用「语法事实 → 索引 → 符号解析 → 可插拔适配器」架构：handler/cron/consumer 绑定按作用域 + import + 类型解析（不唯一进 `unresolved`，不按名字瞎猜）；ORM/路由/MQ/调度框架都是 `adapters/<类别>/*.mjs` 插件（内置 GORM、xorm、gin/hertz、echo、net-http 通用路由、kafka-go/sarama/本地封装、自研订阅注册、robfig/cron、gocron、调度注册封装）；路由前缀支持同包跨文件分组、`go.work`/`replace`/`extraRoots` 外部模块常量，未解析前缀以占位保留；解析不了的项写入 `.atlas/facts/unresolved.jsonl` 并进入 AI 摘要。产出组件 `http_endpoint` / `rpc` / `db` / `mq` / `scheduler`，资源 `table` / `topic`。支持 `.atlas/overrides.yaml` 的 `constants` / `bindings` / `components` 以及 AI `patches` / `rules`。详见 `atlas-adapters/go/README.md`。

### 接到 AI 客户端（MCP）

```json
{
  "mcp": {
    "command": "atlas",
    "args": ["mcp", "--project", "<你的项目路径>"]
  }
}
```

MCP 工具（v0 草案）：`atlas_overview`、`atlas_list_flows`、`atlas_get_flow`、`atlas_get_node`、`atlas_search`、`atlas_get_context`。

## 项目内目录（`.atlas/`）

```
<project>/.atlas/
  config.yaml        # 项目级配置（可提交）
  overrides.yaml     # 人工修正（可提交，优先级最高）
  ai/annotations.json# AI 语义层标注（可提交；scan 时自动合并）
  .gitignore         # 忽略 facts/ model/
  facts/*.jsonl      # entities / edges / components / resources / calls / files
  model/graph.json   # 统一图模型（实体、边、组件、资源、语言覆盖）
  model/flows.json   # 业务流
  model/index.json   # 统计索引
```

## 模块结构（Maven 多模块）

```
atlas/
  atlas-spi/        契约层：统一事实 schema（CodeEntity/flowRole/AiAnnotations）、语言/框架适配器 SPI、配置/覆盖模型
  atlas-contract/   API DTO（v0 草案；AI 接入时冻结）
  atlas-core/       语言无关核心：LayerClassifier（兜底 + 人工覆盖）、FlowDeriver（业务流推导/跨服务映射）
  atlas-ai/         AI 语义层：包级摘要、provider（OpenAI 兼容 / file）、标注校验与应用
  atlas-lang-java/  Java 语言适配器 + JavaLayerProfile（Java 默认分层/流程角色规则）
  atlas-spring/     Spring 框架适配器（MVC / Gateway / Feign / MyBatis / MQ / Scheduled）
  atlas-store/      .atlas 读写（YAML 配置/覆盖、JSONL facts、JSON model、AI 标注）
  atlas-server/     AtlasService + HTTP API（JDK HttpServer）+ MCP stdio
  atlas-cli/        picocli CLI（init / scan / annotate / flows / node / serve / mcp）
  atlas-adapters/go/ Go 外部语言适配器（Node + tree-sitter，经 adapters.external 接入）
  atlas-demo/       夹具与示例（sample-mixed、sample-external、sample-messy-go、外部适配器示例）
  bin/              atlas / atlas.cmd 启动脚本
```

## 扫描流水线

1. 收集文件并应用排除规则（`target/`、`build/`、`node_modules/`、`.git/`、`.atlas/`、`*Test.java` 等）
2. 语言适配器（ServiceLoader SPI）认领并解析 → 统一 facts（`CodeEntity` / `RawEdge` / `RawCall`）
3. 外部适配器（`adapters.external` 子进程 JSONL 协议）补充其他语言事实
4. 各语言适配器 `classify`：用本语言默认规则给出 layer / flowRole（核心层不认识具体语言）
5. AI 语义层标注（`.atlas/ai/annotations.json` 存在时）合并：包/实体 layer、flowRole、额外组件/资源/入口
6. 核心层兜底归一 + `overrides.yaml` 人工覆盖（优先级最高）
7. 框架适配器抽取通用组件与资源
8. 业务流推导（确定性代码，只看契约里的 layer / flowRole / 组件）
9. 落盘 `.atlas/facts/*.jsonl` 与 `.atlas/model/*.json`

### 层分类规则（Java 适配层：`atlas-lang-java/JavaLayerProfile`，注解 + 包路径 + 命名 + 置信度）

| 层 | 典型信号 | 默认呈现 |
|---|---|---|
| ENTRY | `@RestController/@Controller`、Spring MVC 映射方法、`@FeignClient`、MQ 监听、`@Scheduled` | 入口组件 + 业务节点（handler） |
| APPLICATION | `@Service`、`service/impl` 包、`*ServiceImpl/*AppService` | 业务节点 |
| DOMAIN | `domain` 包下的领域服务/模型 | 业务节点（领域模型访问器自动跳过） |
| INFRASTRUCTURE | `@Mapper`、`mapper/dao/repository` 包、Feign 接口 | 折叠为通用组件 |
| SUPPORT | `util/common/config/dto/vo/aspect/filter`、`@Configuration`、生成代码、测试 | 穿透不展示 |
| UNCLASSIFIED | 规则未命中 | 保留证据，人工/AI 可覆盖 |

### 通用组件（Spring 适配器）

- `http_endpoint`：`@RestController` + `@RequestMapping/@GetMapping/...`（合并类与方法路径）；作为业务流种子
- `rpc`：`@FeignClient`（解析 `value/name`、`path` + 方法映射）；跨服务按「HTTP 方法 + 路径」映射到目标服务入口，生成子流引用
- `db`：MyBatis Mapper 方法；表名来自 Mapper XML（含 `<sql>` 片段聚合）或 `@Select/@Insert/@Update/@Delete` SQL；输出 `read/write`
- `mq`：`@RabbitListener/@KafkaListener/@RocketMQMessageListener/@JmsListener`（消费）；`*Template.send/convertAndSend/syncSend` 等调用（生产）
- `scheduler`：`@Scheduled(cron/fixedRate/fixedDelay)`
- `gateway`：本地 YAML 中的 `spring.cloud.gateway.routes`（id/uri/predicates/filters）
- 资源：`table:*`、`topic:*`

### 业务流推导

- 种子：每个 entry 组件（`http_endpoint`、`rpc`、mq consume、`scheduler`）
- 从 handler 沿 `calls` 边走：`flowRole=callable` 才参与遍历（语言无关）；支撑/未分类层穿透但不展示；通用组件（rpc/db/mq）折叠为节点；应用/领域层作为业务节点
- 多个入口命中同一 handler 方法 → 合并为同一流（aliases）
- 流名：方法 Javadoc 首行 / `@Operation(summary)` / `@ApiOperation` / 兜底触发名
- 业务域：写资源指纹主表（无表则服务名）；读/写按是否写表或发消息判定
- 共享节点不复制：全局一份图，通过 `flowRefs`（node → flowIds）多对多归属
- 标注常量解析：`@FeignClient(value = ServiceNameConstants.FILE_SERVICE)` 会解析静态字符串常量
- 所有结论带 `evidence`（file:line + rule）与 `confidence`

### 配置示例

`.atlas/config.yaml`（`atlas init` 生成）：

```yaml
version: 0
project: { name: "", build: auto }
languages: ["auto"]        # auto 按特征文件探测；v0.1 内置 java
frameworks: ["auto"]       # v0.1 内置 spring
adapters:
  external: []             # 外部语言适配器命令（子进程 JSONL 协议），如 Go: ["node <atlas>/atlas-adapters/go/atlas-go.mjs"]
scan:
  roots: ["."]
  exclude: ["**/target/**", "**/build/**", "**/generated/**", "**/*Test.java", "**/node_modules/**", "**/.git/**", "**/.atlas/**"]
server: { host: 127.0.0.1, port: 47890 }
ai: { enabled: false, provider: "", promptVersion: "" }   # 预留，AI 接入时定稿
```

`.atlas/overrides.yaml`：

```yaml
version: 0
layers: {}              # entityId: "APPLICATION" 或 "APPLICATION:role"
flows:
  rename: {}            # flowId: 新名称
  merge: []             # [[flowIdA, flowIdB], ...]
  hide: []
hide: []
```

## 多语言与混合语言

- 统一事实 schema：实体带 `lang`，位置统一 `file:line`，关系 kind 通用（calls/extends/implements/contains...）
- 外部适配器协议 `adapters.external`：命令在项目根目录执行（env `ATLAS_PROJECT`），stdout 每行一个 JSON 对象：
  ```json
  {"type":"file","data":{"path":"scripts/report.py","lang":"python","parsed":true}}
  {"type":"entity","data":{"id":"class:scripts/report.py#summarize","kind":"function","name":"summarize","qualifiedName":"scripts/report.py:summarize","service":"external-python","lang":"python","layer":"UNCLASSIFIED","location":"scripts/report.py:5","confidence":0.5}}
  ```
  支持 `entity / edge / call / file / service / constant / component / resource / entry` 九种行（后三种让外部语言直接产出通用组件、资源与业务流入口）。示例见 `atlas-demo/external-adapter-demo.mjs`、`atlas-demo/sample-external` 与 `atlas-adapters/go/`。
- 混合语言项目：未实现适配器的语言文件计入 `unparsed`（`overview.languages[]`），Java 部分照常建模；跨语言连接只走通用组件映射（HTTP / RPC / MQ / DB），不猜同名调用
- JVM 语言接入：实现 `com.atlas.spi.LanguageAdapter` 并通过 `ServiceLoader` 注册（`atlas-spi` 测试里有 `FakeLangAdapter` 验证）

## HTTP API（v0 草案，`127.0.0.1:47890/api/v0`）

| 接口 | 用途 |
|---|---|
| `GET /overview` | 项目总览（services / languages 含 unparsed / 组件统计 / 流统计） |
| `GET /flows?domain=&kind=&readWrite=&ids=` | 业务流列表 |
| `GET /flows/{id}` | 单条流详情（实体、组件、边、证据） |
| `GET /flows/graph?ids=a,b` | 全部 / 部分观察并集子图（含共享节点标记） |
| `GET /nodes/{id}` | 节点详情（所属流、证据、源码位置） |
| `GET /components?kind=&service=` | 通用组件列表 |
| `GET /search?q=` | 检索流 / 实体 / 组件 / 资源 |
| `GET /context?ids=` | 给 AI 的上下文包（预留，`TODO(AI接入定稿)`） |
| `POST /rescan` | 同步重扫并刷新内存模型 |

所有响应：`{"v":"0","data":...}`；`/` 提供只读静态看板页（总览 + 业务流列表 + 详情 JSON）。

## Demo 验证

已验证：

- **主测试项目**：`E:\lhx\atlas-test-projects\mall`（GitHub `macrozheng/mall`，524 个 Java 文件 / **85,204 行 Java**）
  - `atlas scan` 耗时 ~3.3s；实体 4,770（方法 4,159）｜边 6,832｜组件 1,163（http_endpoint 246、db 915、mq 1、scheduler 1）｜业务流 247｜资源 77
  - 最大流示例：`POST /order/generateOrder`（Javadoc 名为「根据购物车信息生成订单」，46 个业务节点、17 个折叠组件、69 条边）
  - 流名已从 `@Operation(summary)` / Javadoc 提取为中文；domains 为 42 张表/服务
- **微服务测试项目**：`E:\lhx\atlas-test-projects\ruoyi-cloud`（`yangzongzhuan/RuoYi-Cloud`，274 个 Java 文件 / 32,612 行）
  - 16 个服务｜实体 2,335（方法 1,988）｜组件 310（http_endpoint 137、rpc 7、db 166）｜业务流 136｜资源 22
  - 7 个 Feign 组件解析出 `targetService` 并映射到目标服务入口；6 条跨服务流生成 `subflows`
- **混合语言夹具**：`atlas-demo/sample-mixed`（Java/Spring + TS/Vue/Python）
  - java 9 文件全部解析；vue 1 / typescript 1 / python 1 计为 `unparsed`
  - 组件 12：http_endpoint 3、rpc 1、db 4、mq 2、scheduler 1、gateway 1；业务流 5
  - `flowGraph(create, createV2)` 并集子图检测出共享节点（`OrderAppService.createOrder` 等）
- **外部子进程适配器夹具**：`atlas-demo/sample-external`（Node 脚本解析 Python）
  - python 文件 parsed 1 / unparsed 0，产出 function 实体
- **Go 测试项目**：DomTok（255 个 `.go` 文件，Hertz + Kitex + GORM + Kafka）
  - 实体 4,696（方法 3,155）｜调用边 7,297｜业务流 119（http 52、rpc 62、mq 5）｜未解决项 1
  - 组件 266：http_endpoint 52、rpc 121（服务端入口 62 + 跨服务调用 59）、db 84（`Table(x.TableName())` 等写法补齐）、mq 9
- **AI 语义层夹具**：`atlas-demo/sample-messy-go`（5 个 Go 文件，非标准目录/命名：web/core/store/hub/beat，自定义 Mux、自定义 DAO、自定义消息总线、time.Ticker 定时）
  - 无 AI 标注：仅 1 个 http_endpoint、1 条流（只有入口 ListOrders）、0 db/mq/scheduler
  - 合并 `.atlas/ai/annotations.json`（13 条标注：5 包 + 2 实体 + 3 组件 + 2 资源 + 1 入口）后：2 条流（`GET /orders`: ListOrders → Process，折叠 db+mq；`定时巡检 Sweep`: Sweep，折叠 db）、4 个组件
  - `atlas annotate --provider file:.atlas/ai/annotations.json` 走通标注写出 + schema 校验
- **Go 适配器 v2 夹具**（`GoAdapterV2Test`）：跨项目 `replace` 路由前缀、未解析前缀占位 + unresolved、跨文件分组变量、xorm（Table/Get、Session.Insert、Table(&Model{}).Find、原生 SQL）、自研订阅注册规则（AI rules）、cron `AddJob(变量)` / 同包同名函数绑定
- **异构真实项目**：`gin-vue-admin`（389 个 `.go`，gin + GORM + cron，`enter.go` 包级变量注入、相对路径分组路由、链式 `.Use()` 中间件）
  - 实体 1,794｜边 3,160｜业务流 204｜组件 482：http_endpoint 260、db 221、scheduler 1（真实定时任务入口）｜资源 44｜未解决项 3（运行时配置前缀占用位、外部 handler）
- **Java 回归**：`mall`（524 个 Java 文件）扫描结果与重构前一致：实体 4,770｜边 6,832｜流 247｜组件 1,163
- **测试**：`mvn test` 通过（`SpiDiscoveryTest`、`SampleMixedTest`、`LegacyFeaturesTest`、`LayeredArchTest`、`GoAdapterV2Test`）
- 已验证：CLI（init/scan/flows list/flows show/node）、HTTP 9 接口 + 静态页 + `/rescan`、MCP stdio（initialize/tools/list/tools/call，6 个工具）

## 留待 AI 接入时定稿

- `/context` 上下文包的字段与粒度（给 AI 喂什么）
- AI 标注的更多能力：歧义消解候选选择、业务词典（按业务线作用域）、约定规则沉淀
- MCP 工具最终命名与参数（v0 已按上述跑通）
- `ai:` 配置段的 prompt 版本管理
- 更多语言适配器（Kotlin/TS/Python…）与更多框架适配器
