# 业务流分析完整实施方案（2026-12-26）

> 汇总 `docs/2026-12-26-service-flow-contract.md`（总纲）、`docs/2026-12-26-java-db-table-patterns.md`、`docs/2026-12-26-go-db-table-patterns.md`、`docs/2026-12-26-resource-patterns.md`、`docs/2026-12-26-ai-contract.md`。
> 一句话：**代码层产出确定性事实与锚点，AI 层在事实之上生成业务步骤与跨进程桥，代码层校验锚点与资源，校验不过的标黄或标红并回问 AI，最终产物给人类视图。**

## 1. 总体流程

```
项目源码（Java / Go）
   │  语言适配器（确定性抽取）
   ▼
facts/：入口 · service 单元/方法/语法块/调用点 · DB/Redis/Kafka/HTTP-RPC 资源锚点 · schema 表 · unresolved 缺口
   │  按入口切子图导出
   ▼
ai-view/<entry>.json  ──→  AI 生成业务框架（Group / Step / Link / Attachment，带声明与锚点）
   │                          │
   │                          ▼
   │                     代码层校验（锚点存在性 · 资源声明匹配 · 结构 · 入口）
   │                          │  失败项 + 源码片段回问 AI，最多 2 轮修订
   │                          ▼
   └────────────────→ flow/groups/*.json · flow/view-model.json（verified / unverified / refuted）
                              │
                              ▼
                    人类视图：入口 → 业务步骤块 → kafka → 后续链路；附件挂步骤
```

## 2. 模块划分

### 2.1 代码层（facts 生产者）

- Java：`atlas-lang-java` / `atlas-spring` 内改造；Go：`atlas-adapters/go`
- 统一输出契约（`atlas-contract`）：entries / services / resources-{db,redis,kafka,http-rpc} / schema-tables / unresolved
- 各语言按对应写法清单实现：
  - Java：MyBatis 系（按 `<mapper>` 内容识别、`<include>` 展开、动态表进 unresolved）、JPA/JdbcTemplate/JOOQ 等按需、Redis（Spring Data/Redisson/注解缓存）、Kafka/RocketMQ/RabbitMQ、HTTP/RPC、`@Scheduled`/XXL-JOB/Quartz
  - Go：GORM（TableName + NamingStrategy + Raw/Exec + gen）、database/sql + sqlx + pgx、embed SQL、sqlc、ent、xorm、bun、GoFrame、Beego、Squirrel/goqu；go-redis/redsync；kafka-go/sarama/confluent/rocketmq/amqp091/asynq；gin/echo/chi/net/http/gRPC/kitex；robfig/cron/gocron/xxl-job
- 缺口全部写入 `unresolved.jsonl`，每条带 `kind / file / line / expression / candidates / detail`

### 2.2 校验层

- 锚点校验：方法 / `file + 行区间` / 调用点 / 资源点回查 facts
- 资源声明匹配：按 DB/Redis/Kafka/HTTP/RPC 各自协议做 matched / missing / extra / derived / unresolved
- 状态引擎：verified / unverified / refuted（规则见 ai-contract §3）
- 资源声明匹配结果写回 Group，并汇总到 Link 与 Group 状态

### 2.3 AI 层

- ai-view 导出（按入口子图 + 预算裁剪，截断进 gaps）
- AI 调用与 schema 校验（ai-framework/1）
- 回环：失败项 + 源码片段 + 候选回问，最多 2 轮；每轮留档 `.atlas/ai-runs/<runId>/`
- 防编造：AI 输出中引用的表/key/topic/入口一律经代码层匹配，不通过即 unverified/refuted

### 2.4 产物与视图层

- 落盘：`.atlas/facts/`、`.atlas/flow/`、`.atlas/ai-view/`、`.atlas/ai-runs/`、`meta.json`（factsHash + 版本）
- 人类视图只读 `flow/view-model.json`；**新建独立前端看板**（旧看板保留不动），渲染主链 + 箭头分色 + 附件 + 详情页；视觉沿用 Jarvis 前端规范——深绿侧栏 `#16372a`、标题栏 `#102c20`、偏白画布 `#f7faf6`、主操作色 `#2a7f52`、2px 分割线、`Segoe UI` + `Microsoft YaHei UI`、整数号字号（正文 15px）、圆角 10–16px、动效 ≤300ms、反 AI slop（无左侧色条 / 渐变文字 / 玻璃拟态 / 嵌套卡片）
- CLI / HTTP / MCP 增加导出 AI 视图、触发校验、查看 unresolved 的命令

## 3. 里程碑

### M0 契约冻结

- 交付：本批文档（总纲 + 两份表访问清单 + 资源清单 + AI 契约 + 本方案）+ JSON Schema 文件（facts / ai-view / ai-framework / view-model / unresolved）
- 验收：Schema 能被现有样例通过校验；文档交叉引用无死链

### M1 Java 代码层补锚点质量

- 范围：`service-flow-contract.md` §8 的 4 项待修——MyBatis XML 按内容识别、`information_schema.*` 系统表不剥前缀当业务表、Java unresolved 队列、Mongo Repository 区分；facts 落盘
- 验收（mall / ruoyi-cloud）：假表 0、空表 0、unresolved 100% 留痕；mall 76 表、ruoyi-cloud 20 张真表不回退

### M2 Go 代码层补锚点质量

- 第一批：去掉模型无 `TableName()` 时的类型名兜底 → 改为读命名策略派生（标 derived）或进 unresolved；GORM 的 NamingStrategy / Joins / Preload / gen / Transaction 链；database/sql + sqlx + pgx 字面 SQL；`//go:embed` 与 `os.ReadFile` 的 .sql；schema 来源（migrate / goose / bun migrate / ent / AutoMigrate / sqlc）
- 第二批：sqlc、ent、bun、GoFrame、Beego、Squirrel/goqu；Mongo/ES 归非 SQL 附件
- 验收（DomTok / gin-vue-admin）：假表 0、unresolved 100% 留痕；既有 Go 扫描结果不回退

### M3 资源抽取补齐（Java + Go）

- 范围：Redis、Kafka/MQ、HTTP/RPC、入口（定时任务/消费入口/路由）按 `resource-patterns.md` 落地；key / path 模板化；TTL、group、broker 等配置值附取
- 验收：两个 Java 项目 + 两个 Go 项目里，每类资源至少在一个真实项目上对上样本（与源码人工抽查一致）；动态 key/topic 进 unresolved

### M4 AI 闭环 MVP

- 范围：ai-view 导出 → AI 生成 Group → 校验（锚点/资源/结构/入口）→ 回环（≤2 轮）→ flow/view-model 落盘
- 验收：**Java 用 mall、Go 用 DomTok** 各跑通至少 1 条完整业务流（含至少 1 条 kafka 跨进程桥）；AI 锚点回查源码 100% 命中；抽样 10 条步骤/声明，正确率 ≥ 90%

### M5 人类视图

- 范围：**新建独立前端看板**（旧看板不动）——入口 → 步骤块 → kafka → 消费者后续链路；db/redis/kafka/dao 附件挂步骤；箭头按 http/db/redis/kafka_produce/kafka_consume/rpc 分色；详情页按块类型展示；视觉按 §2.4 的 Jarvis 前端规范
- 验收：点开一条业务流，每个节点/附件都能下钻到 `file:line`

## 4. 统一验收指标

- **假资源 = 0**：不在 schema / 配置 / 代码锚点里的表、key、topic、入口一律 unverified 或 refuted，不进入最终流
- **unresolved 留痕率 = 100%**：解析不出全部进队列，无静默丢弃
- **AI 锚点可回查率 = 100%**：每个锚点都能定位到源码行
- **回环收敛**：≤2 轮修订后所有节点状态完整
- **回归**：mall / ruoyi-cloud / DomTok / gin-vue-admin 既有扫描结果不回退

## 5. 风险与对策

- 动态表名/key/topic/路由占比高 → 不猜，模板化或进 unresolved，视图显式标黄
- AI 编造步骤或资源 → 声明匹配 + refuted + 失败项进 unresolved 留档
- 大项目超上下文 → 按入口切子图，预算截断处写入 gaps
- 生成代码（sqlc/ent/gorm gen）锚点错位 → 锚点归源文件（.sql / schema），调用点留在业务方法
- 内部封装库/反射/AOP/跨模块接口实现等静态盲区 → 声明式规则（go-rules / conventions）优先，无法覆盖进 gaps 明确标注
- 视图改版 → 新看板独立消费 `flow/view-model.json`，旧看板保持原样

## 6. 已定决策（2026-12-26 主人确认）

1. Go 基线项目：DomTok + gin-vue-admin
2. AI 回环默认最多 2 轮修订
3. M4 第一条完整业务流：Java 用 mall（有 mq + scheduler 样本），Go 用 DomTok（有 kafka、redis、gorm）
4. 人类视图：新建独立前端看板，旧看板不动
