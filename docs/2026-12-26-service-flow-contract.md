# 业务流 / 代码流新架构约定（2026-12-26）

> 来源：2026-12-26 主人草图与讨论。作为后续实现的契约：先定约定，再按约定改代码与评估。
> 原则一句话：**代码提供「在哪里」，AI 决定「是什么步骤」**。

## 1. 总原则

- **确定性归代码，语义归 AI**：代码层只做规范、可验证的抽取；业务分组、步骤划分、跨进程连接、描述文案归 AI 层。
- **AI 的每条结论必须挂代码锚点**，并能被代码层校验（锚点存在、资源一致）；校验不过标 `unverified` / `refuted`。
- **代码层只做 service 内分析**：方法、语法块、调用点、资源访问点；不做分层抽象（controller/service/dao 分层留给 AI）、不猜跨进程、不切业务步骤。
- **跨进程桥由 AI 提议、代码验证**：例如 service → Kafka → consumer，AI 给出连接假设，代码层验证两端锚点（topic、消费入口）存在。
- **解析不出的一律进 unresolved**：不拿类型名/列名兜底，不静默丢弃。
- **不做无 AI 降级**：这套东西就是给 AI 用的，无 AI 时不要求能独立看懂。

## 2. 代码层输出（确定性事实 + 缺口）

- **service 单元**：service 接口/实现类、方法、字段类型（用于后续 dao 调用解析）
- **代码块**：按语法切分的语句块 / 控制流段（顺序块、if/else、循环、try），带 `file` + `startLine` + `endLine`
- **调用点**：scope / name / args / 位置；能解析的产出边，解析不了的写入 unresolved 候选（不丢）
- **资源访问点（附件源数据）**：
  - DB：mapper 方法 → 表名、列名、SQL、读写操作；注解 SQL（`@Select/@Insert/@Update/@Delete`）同样抽取
  - Redis：key（字面量与拼接）、数据结构、过期时间、客户端调用点
  - Kafka / MQ：topic、配置信息、生产者调用点、消费者监听入口
  - DAO：接口/实现类、方法、对应资源
  - 其他外部调用：URL / SDK 包装等，看不清的进 unresolved
- **入口**：HTTP 路由、定时任务（既可做入口，也可作为业务后续链的链接）、MQ 消费等，带可定位锚点

## 3. AI 层输出（语义与结构）

- **业务功能分组（Group）**：多个入口归为一个业务（如订单 = 创建/修改/删除/查询）
- **业务步骤（Step）**：按业务动作划分，不按代码边界切（不是「一个方法=一步」）；锚点可为方法、行区间、调用点、读写点，可多个；有函数写函数，没函数直接给行区间（如 line 1-10）
- **步骤间交互**：顺序、循环、分支
- **跨进程连接（Link）**：AI 给出假设连接，两端锚点交给代码验证
- **描述文案**：功能名、步骤描述、块简要描述（"简要描述"）
- **状态**：`verified` / `unverified` / `refuted`，来自代码层校验

## 4. 数据契约（草案）

- **Anchor**：`{ kind: method | block | callSite | resource, file, startLine, endLine?, entityId? }`
- **Step**：`{ id, order, title, summary, anchors[], interactions[{ type: seq|loop|branch, target? }], resources[], externalDeps[], evidence[], status }`
- **Group（给人类的主链）**：`{ id, title, entries[], nodes[](step / kafka / entry), links[], attachments[], status }`
- **Attachment（无法成为调用链的挂件）**：
  - `db`：`{ table, columns[], sql, operation }`
  - `redis`：`{ key, structure, server?, ttl?, description }`
  - `kafka`：`{ topic, config, producers[], consumers[], consumerEntry }`
  - `dao`：`{ classId, methods[] }`
- **Link 类型（前端用不同颜色箭头区分）**：`http`、`db`、`redis`、`kafka_produce`、`kafka_consume`、`rpc`（可扩展其他）
- **校验**：锚点存在；步骤声明的资源与锚点抽出的资源一致；AI 给的表/队列/入口在代码事实里存在；不存在则标红

## 5. 人类视图规范（功能层面）

- **主链**：入口（如 `POST user/create`）→ service 业务步骤块（"简要描述"）→ kafka（consumer）→ 消费者及后续链路……
- **附件**：挂在步骤上/下方，如 DAO 层（结构体/类）、数据库（表名）、Redis（key/数据结构）
- **视觉**：不同模块用不同形状/颜色；箭头按 Link 类型分色。controller 是形式化调用，可合并成一个块，不单独展开
- **详情页按块类型不同**：
  - service 块：AI 生成的总览结构图 + 具体函数体抽象（函数或行区间）+ 步骤间交互（循环、分支）+ 调用到的具体函数与匿名函数 + 之前版本已有内容
  - 数据库块：表名、列名、对应 SQL
  - Redis 块：key、数据结构、服务器位置、过期时间等尽量全 + 该处 Redis 功能简要描述
  - Kafka 块：配置信息、生产者/消费者、消费具体入口等

## 6. AI 视图

- 给 AI 看的是**更详细的代码链路 + 完整链路**，不把常规链路封装好就行：网关、router 等完整信息都给 AI
- 实现上可以保留这个视图，但真正运行后不展示给人，只给 AI 消费

## 7. 当前 service 层能力评估（2026-12-26，基于 mall / ruoyi-cloud 实扫）

### mall（524 Java 文件）

- service 类 99 / service 方法 646；service→mapper/dao 调用边 302 条，涉及 234 个 service 方法
- db 组件 915，其中 59 个表为空（6.4%）
  - 48 个来自被路径过滤跳过的 28 个 `dao/*.xml` mapper 文件（文件在 `resources/dao/` 且文件名 `*Dao.xml`，当前规则只认 `/mapper/` 或文件名含 mapper）
  - 11 个来自 Mongo Repository（`MemberBrandAttentionRepository` 等，被当成 db、无表，属正常无表）
- 抽出的 76 张表与 `mall.sql` 的 76 张建表定义完全一致：**0 个假表名**
- 姓名匹配估计 DAO 调用 324 条，解析出 320 条（98.8%）

### ruoyi-cloud（274 Java 文件）

- service 类 50 / service 方法 452；service→mapper/dao 调用边 198 条，涉及 161 个 service 方法
- db 组件 166，全部有表
- 抽出 22 张表：20 张与建表 SQL 一致，**2 个假表名**：`columns`、`tables`（来自 `information_schema.columns / tables`，取 last dot 后把 schema 前缀剥掉了）
- 姓名匹配候选 219 条，解析出 198 条；其余多为同名 service 方法或 `SpringUtils.getAopProxy(this).xxx` 调用，非漏解析 DAO

### 结论

- **DAO 调用解析**：在规整的 Spring + MyBatis 项目上基本可用（接口字段注入→接口方法→mapper 方法），主要风险是启发式解析不产生 unresolved
- **表名识别**：存在两类问题——XML 路径过滤漏 `dao/*.xml`（48 个空表）；`information_schema.*` 产生 2 个假表名；Mongo Repository 被误归为 db 但无表
- 这些正好对应「代码层只做确定性分析」要优先修的锚点质量问题

## 8. 待修问题（优先级从高到低）

1. **MyBatis XML 识别**：改为按内容（`<mapper namespace=...>`）识别，而不是路径/文件名过滤；修完重扫 mall，空表应从 48 → 0
2. **假表名**：带 schema 前缀的系统表（`information_schema.*`）不剥 schema 当业务表，应忽略或标记为系统表；目标假表名 = 0
3. **Java 侧 unresolved 队列**：调用解析不到、接口无实现、mapper 方法无 SQL 等写入 unresolved，不再静默丢弃
4. **Mongo Repository 区分**：识别为 mongo/附件类型，不混进 SQL db 组件
5. 按本约定实现「AI 框架 + 代码锚点校验」和两类视图

## 9. 关联文档

- `docs/2026-12-26-java-db-table-patterns.md`：Java 数据库表访问常见写法清单 + AI 声明表 → 代码层匹配协议
- `docs/2026-12-26-go-db-table-patterns.md`：Go 数据库表访问常见写法清单 + AI 声明表 → 代码层匹配协议（Go 版）
- `docs/2026-12-26-resource-patterns.md`：Redis / Kafka·MQ / HTTP·RPC / 入口写法清单（Java + Go）与匹配协议
- `docs/2026-12-26-ai-contract.md`：AI 视图、AI 框架 schema、校验回环、落盘产物
- `docs/2026-12-26-implementation-plan.md`：完整实施方案（模块、里程碑、验收、风险）
- `docs/2026-12-25-plugin-retrospective.md`：上一轮插件化尝试的复盘（bad case 与教训）
