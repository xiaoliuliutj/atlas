# AI 层交互契约：AI 视图 / AI 框架 / 校验回环 / 落盘产物（2026-12-26）

> 配套 `docs/2026-12-26-service-flow-contract.md`（总纲）、`docs/2026-12-26-java-db-table-patterns.md`、`docs/2026-12-26-go-db-table-patterns.md`、`docs/2026-12-26-resource-patterns.md`。
> 目的：把「代码层给 AI 看什么、AI 交回什么、代码层怎么校验、错了怎么回问、产物怎么落盘」定死。

## 1. AI 输入：AI 视图包（ai-view）

- 给 AI 的是**完整代码链路 + 资源锚点 + 缺口清单**，不做常规链路封装（网关、router、拦截器等全给）
- 一次只导出一个入口子图，避免上下文爆炸；导出格式统一 JSON 文件：`.atlas/ai-view/<entryId>.json`
- 结构：

```json
{
  "schemaVersion": "ai-view/1",
  "project": { "name": "mall", "language": "java" },
  "entry": {
    "id": "entry:http:POST /order/create",
    "kind": "http | mq | schedule",
    "title": "POST /order/create",
    "anchor": { "kind": "method", "file": "...", "startLine": 1, "entityId": "..." }
  },
  "serviceUnits": [
    {
      "serviceId": "class:com.x.OrderServiceImpl",
      "methods": [
        {
          "id": "method:create",
          "anchor": { "kind": "method", "file": "src/.../OrderServiceImpl.java", "startLine": 42, "endLine": 90 },
          "blocks": [
            { "kind": "seq|if|loop|try", "file": "...", "startLine": 42, "endLine": 50 }
          ],
          "calls": [
            { "callSite": { "file": "...", "startLine": 45 }, "name": "orderMapper.insert", "targetServiceId": "class:com.x.OrderMapper", "unresolved": false }
          ],
          "resources": [
            { "kind": "db", "anchor": { "kind": "resource", "file": "...", "startLine": 47 }, "detail": { "table": "oms_order", "operation": "write", "via": "mybatis-xml" } }
          ]
        }
      ],
      "resources": []
    }
  ],
  "schemaTables": ["oms_order", "oms_order_item"],
  "gaps": [
    { "kind": "table_name | redis_key | kafka_topic | route_prefix | handler_binding", "file": "...", "startLine": 12, "expression": "...", "candidates": [] }
  ]
}
```

- 语言差异只在 `serviceId` 形态（见对应语言文档）与资源写法；字段结构两语言统一
- 预算控制：按入口沿调用边取子图（深度由预算定），被截断处写进 `gaps` 标明「因预算截断」，不静默丢

## 2. AI 输出：AI 框架（Group）

```json
{
  "schemaVersion": "ai-framework/1",
  "groupId": "group:order",
  "title": "订单",
  "summary": "订单创建/修改/删除/查询",
  "entries": ["entry:http:POST /order/create"],
  "nodes": [
    { "id": "entry:http:POST /order/create", "type": "entry", "title": "POST /order/create" },
    { "id": "step-1", "type": "step", "title": "校验并锁库存", "summary": "查商品库存并扣减", "anchors": [ { "kind": "method", "file": "...", "startLine": 42, "endLine": 90 } ], "interactions": [ { "type": "seq", "target": "step-2" }, { "type": "loop", "target": "step-2" }, { "type": "branch", "target": "step-3", "condition": "库存不足" } ], "resources": [ { "kind": "db", "table": "oms_order", "operation": "write" }, { "kind": "redis", "key": "stock:{skuId}", "structure": "string" }, { "kind": "kafka", "topic": "order-created", "role": "produce" } ], "externalDeps": [ { "kind": "http", "target": "stock-service", "method": "POST", "path": "/stock/lock" } ], "status": "unverified" },
    { "id": "kafka-1", "type": "kafka", "title": "order-created", "anchors": [ { "kind": "resource", "file": "...", "startLine": 88 } ] },
    { "id": "step-2", "type": "step", "title": "事务内落库", "summary": "...", "anchors": [], "interactions": [], "resources": [], "externalDeps": [], "status": "unverified" }
  ],
  "links": [
    { "id": "link-1", "type": "http | db | redis | kafka_produce | kafka_consume | rpc", "from": "entry:http:POST /order/create", "to": "step-1", "anchors": [], "evidence": "...", "status": "unverified" }
  ],
  "attachments": [
    { "id": "att-db-1", "type": "db", "table": "oms_order", "operation": "write", "anchors": ["...:47"], "status": "unverified" },
    { "id": "att-redis-1", "type": "redis", "key": "stock:{skuId}", "structure": "string", "ttl": null, "anchors": ["...:55"], "status": "unverified" },
    { "id": "att-kafka-1", "type": "kafka", "topic": "order-created", "config": {}, "producers": ["...:88"], "consumers": [], "status": "unverified" },
    { "id": "att-dao-1", "type": "dao", "classId": "class:com.x.OrderMapper", "methods": ["insert", "selectById"], "status": "unverified" }
  ]
}
```

### AI 输出规则

1. 锚点只能是输入里出现过的：方法、`file + 行区间`、调用点、资源点；AI 新增的声明一律先当「声明」等校验
2. 步骤按业务动作切，不按方法边界；一个步骤可挂多个锚点，也可直接写行区间
3. 资源声明字段按资源类型固定（db/redis/kafka/http/rpc/dao，见资源清单文档），声明即「AI 声称这里用到了它」
4. 跨进程桥（kafka 等）必须给两端锚点；消费端入口没解析出来时，链路停在 kafka 节点并把缺口写进 `gaps` 引用，不编造消费入口
5. AI 用到的每个资源必须在某个 step 的 `resources` 或 attachment 里出现，不隐式使用
6. 输入 `gaps` 里的缺口：AI 可以据此写 `unverified` 提示，不能当成已核实事实写进步骤描述

## 3. 代码层校验与状态判定

### 3.1 校验步骤

1. **锚点校验**：`method` / `block` / `callSite` / `resource` 逐条回查代码事实（方法存在、行区间落在该文件行数内且语法块存在、entityId 存在）
2. **资源校验**：按资源清单文档的匹配协议，把 `resources` / `attachments` / `externalDeps` 与锚点覆盖到的代码事实资源做 matched / missing / extra / derived 匹配
3. **结构校验**：schema 合法性、id 引用完整、interactions 目标存在、link 两端节点存在
4. **入口校验**：Group 的 `entries` 必须存在于代码事实的入口表（路由 / 消费入口 / 调度任务）

### 3.2 状态判定

- **verified**：锚点全部存在 + 资源声明全部 matched（精确匹配，或 derived 匹配且置信度达标）+ 结构校验通过
- **unverified**：锚点存在，但存在 `missing` 资源声明、`derived` 低置信、或依赖 `gaps` 未解决项；不阻塞进入视图，标黄并附原因
- **refuted**：锚点不存在 / 行区间不存在 / 入口不存在 / 声明的表在代码锚点与 schema 都不存在 / 声明的 topic、key 在代码与配置都找不到
- 资源级状态向上汇总到 step（取最差），再汇总到 Group 与 Link（任一端 refuted 则 link refuted）

### 3.3 回环协议（AI ↔ 代码层）

- 第 0 轮：导出 ai-view → AI 生成框架 → 代码层校验
- 若存在 missing / extra / invalidAnchors / 结构错误：生成 `feedback`（只含失败项 + 对应源码片段 + 候选列表 + 上轮错误），回给 AI 修订
- 默认最多修订 2 轮（总 AI 调用 ≤ 3 次）；回环上限可配
- 修订只允许 AI 改它自己输出的节点/声明，不能改代码事实
- 仍不通过：状态固化（unverified / refuted 留档），失败项写入 `.atlas/facts/unresolved.jsonl`（kind = ai_claim_missing 等），不阻塞其它步骤
- 每轮留档：`.atlas/ai-runs/<runId>/round-<n>-input.json` / `-output.json` / `-feedback.json`

## 4. 落盘产物（`.atlas/`）

### 代码层确定性事实 `facts/`

- `entries.jsonl`：入口（http 路由 / mq 消费 / 调度任务），带锚点与所属 service
- `services.jsonl`：service 单元、方法、语法块、调用点（含未解析候选）
- `resources-db.jsonl` / `resources-redis.jsonl` / `resources-kafka.jsonl` / `resources-http-rpc.jsonl`：资源访问点
- `schema-tables.json`：schema 来源抽到的表/索引清单
- `unresolved.jsonl`：统一缺口队列（`kind / file / line / expression / candidates / detail`）

### AI 层产物 `flow/`

- `flow/groups/<groupId>.json`：合并校验状态后的 Group（AI 输出 + 校验结果）
- `flow/flows.json`：各 Group 摘要列表（给列表页）
- `flow/view-model.json`：给人类视图的渲染模型

### 版本与失效

- `meta.json` 记 `schemaVersion`、`factsHash`、`generatedAt`、`aiRunId`
- facts 变化（重新扫描）后 `factsHash` 不一致的旧 Group 标 `stale`，重跑校验或重生成

## 5. 人类视图消费（view-model）

- 前端只读 `view-model.json`（`.atlas/flow/view-model.json`，经 `/api/v0/view-model` 提供），不读旧扫描器的 flows/domains，也不读 AI 原始输出；没有该文件时看板回退到示例视图（`sample-view-model.json`，界面明确标注示例）
- 结构：
  - `groups[]`：`{ id, title, summary, status, entries[] }`——`title` 是 AI 定的业务名（如「订单」）；左侧导航只展示业务分组，不展示表名 / 模块名 / 代码标识
  - `entries[]`：`{ id, title, kind: http | schedule | mq, method?, path?, cron?, nodes[], links[], attachments[] }`——入口标题是业务动作名；每个入口一条主链
  - `nodes[]`：`{ id, kind: entry | step | kafka, title, summary, status, interaction?, detail }`；`detail` 按类型给 `anchors`（`{file, line}[]`）、`method`、`handler`、`topic`、`role`、`cron` 等
  - `links[]`：`{ from, to, type: http | schedule | flow | rpc | db | redis | kafka_produce | kafka_consume, label?, status }`，前端按 type 上不同颜色箭头（`flow` = 步骤流转，虚线）
  - `attachments[]`：`{ id, stepId, type: db | redis | dao | kafka, title, summary, status, detail }`，挂在 `stepId` 对应步骤下方
- 状态：`verified | unverified | refuted`（已核实 / 待确认 / 已驳回），卡片、抽屉、图例统一使用
- 详情抽屉按节点/附件类型渲染 `detail`：db（表名、列、SQL）、redis（key、结构、TTL、说明）、dao（类、方法）、kafka（topic、角色、备注）；锚点可复制 `file:line`

## 6. 关联文档

- `docs/2026-12-26-service-flow-contract.md`
- `docs/2026-12-26-java-db-table-patterns.md`
- `docs/2026-12-26-go-db-table-patterns.md`
- `docs/2026-12-26-resource-patterns.md`
- `docs/2026-12-26-implementation-plan.md`
