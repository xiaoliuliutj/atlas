# 星图 Atlas · 数据库表名读取 · 进度、踩坑与交接（2026-12-26）

> 分支 `feat/db-table-extraction`，代码 commit `5ca38dd`（未合 main、未 push）。
> 本轮目标「先把数据库表名读取调通」已完成到可交接状态；本篇把进度、踩过的坑、分析过的内容和剩余缺口写全，后续接续时先读这篇。

## 一、进度

### 已完成改动（commit `5ca38dd`）

Go（`atlas-adapters/go/`）

- `naming.mjs`（新增）：命名策略派生。模型没有 `TableName()` 时，按 ORM 命名规则从 struct 名推表名：
  - xorm：SnakeMapper / GonicMapper（缩写词感知，`HTTPServer → http_server`、`GPGKey → gpg_key`）、`names.NewPrefixMapper(..., "prefix")`
  - gorm：snake_case + 复数（`UserInfo → user_infos`）、`schema.NamingStrategy{TablePrefix, SingularTable}`
  - 从全项目源码文本探测配置（`detectNamingConfig`）；结果标 `derived`（置信度 0.55，`sqlSource=xorm:derived / gorm:derived`）
- `analyzers/dataaccess.mjs`：模型无 `TableName()` 时走派生；只有「该位置指向的类型确实是 struct」才派生（同目录定义优先，切片别名等同名类型不算）
- `adapters/dataaccess/gorm.mjs`：`Scan / ScanRows / Row / Rows` 是结果绑定（`RESULT_BIND_ONLY`），不再当表名来源
- `index.mjs`：类型索引区分 `struct / interface / type`（原来非 interface 一律当 struct，切片别名会被派生成假表）
- `atlas-go.mjs`：把 `detectNamingConfig(sources)` 挂到 `analyzerCtx.naming`

Java（`atlas-spring/src/main/java/com/atlas/spring/SpringFrameworkAdapter.java`）

- Mapper 判定收紧：接口，或带 `@Mapper` 注解的类；`.mapper.` / `.dao.` 包里的包装类、Redis DAO 不再误判
- 泛型基座接口（`BaseMapperPlus<T,V> extends BaseMapper<T>`）跳过，不产表也不记 unresolved
- 无声明方法的 MyBatis-Plus Mapper：生成一条 `XxxMapper:BaseMapper` db 组件（`method=(BaseMapper CRUD)`、`operation=read/write`、`sqlSource=mybatis-plus`，表来自实体 `@TableName`）
- `resolveMapperEntityTable` 排除 Easy-Es DocumentMapper（`BaseEsMapper` / `*EsMapper`），不混进 SQL 表

### 重扫结果对照（2026-12-26）

| 项目 | unresolved 前→后 | 表数 前→后 |
|---|---|---|
| Gitea（Go 盲测） | 624 → 147（table_name 548 → 71） | 84 → 123 |
| RuoYi-vue-plus（Java 盲测） | 124 → 4 | 12 → 28（ry_vue.sql 24 张全中） |
| DomTok（Go） | 21 → 19 | 18 → 18 |
| gin-vue-admin（Go） | 首次重扫 | 31 表 / 31 unresolved（table_name 7） |
| mall（Java） | 59 → 59 | 76 → 76（不回退） |
| ruoyi-cloud（Java） | 0 → 0 | 20 → 20（不回退） |

- 验证：六个项目逐一重扫；`mvn test` 26 项中 `ReconTest / LearnTest` 3 项失败为 Windows 下 YAML 路径反斜杠的既有问题（stash 后在 `77e733b` 上复现，与本次无关）
- 结果数据：各项目根目录 `.atlas/facts/unresolved.jsonl`（2026-12-26 11:05 重扫）
  - 盲测项目：`gitea`、`ruoyi-vue-plus`
  - 回归项目：`mall`、`ruoyi-cloud`、`DomTok`、`gin-vue-admin`、`go-fixture`

## 二、踩过的坑

### Go 侧（已修）

1. **模型大多没有 `TableName()`**：Gitea 的 xorm 用 GonicMapper、DomTok 的 gorm 用默认 snake + 复数 → 不做命名策略派生就 548 条 table_name 全进 unresolved
2. **切片别名被当模型**：`type IssueList []*Issue` 在 index 里被当 struct，派生出假表（comment_list / issue_list / repository_list / runner_group_with_owner）
3. **gorm `Scan(&x)` 不是表来源**：Scan 只是把结果绑到目标结构体（常见于 Raw SQL 结果接收），DomTok 的 `SkuStock` 因此成了假表
4. **`new(Type)` 没被认作模型来源**：xorm/gorm 的 `Table(new(X))` / `Find(new(X))` 都靠类型推表
5. **派生要确认目标类型是 struct**：同目录的定义优先（切片别名不算），同目录没有才按 import / 同名 struct 认

### Java 侧（已修）

1. **按包名一刀切判 Mapper**：`.mapper.` / `.dao.` 里的包装类、Redis DAO、ES Mapper 全被当 MyBatis Mapper，产生大量噪声 unresolved
2. **泛型基座接口**：`BaseMapperPlus<T,V> extends BaseMapper<T>` 的实体类型是类型参数，不产表，也不能记 unresolved
3. **无声明方法的 Mapper 不产表**：MyBatis-Plus CRUD 全靠继承 BaseMapper 的 Mapper 不声明方法，表抽不出来（如 `SysConfigMapper`）
4. **Easy-Es DocumentMapper**：ES 的 Mapper 被当 SQL 表

### 还没处理的坑（留给接续的人，均有实例）

见「三、Gitea 剩余 71 条 table_name 拆解」，按性价比排序：

1. 函数内局部 `type` 声明没进索引
2. 局部变量声明类型 / 命名切片元素类型没追
3. 迁移/schema 操作被当业务表访问（且 receiver 是接口包装 `base.EngineMigration`，xorm 适配器不认）
4. 字面 SQL `Exec` 的 unresolved expression 记错成参数
5. 无表 SQL（`SELECT 1`）产出 table_name unresolved 噪声
6. `any` 闭包参数需要跨过程分析（`bean`）

## 三、分析过的内容

### Gitea 剩余 71 条 table_name 拆解（2026-12-26 11:05 重扫）

Gitea unresolved 共 147：table_name 71、candidate 49、handler_binding 16、consumer_registration 9、route_prefix 2。

table_name 71 条：

- **26 条在 `modelmigration/`**
  - 21 条：类型声明在函数体里（`type ProjectBoard struct{...}` 就写在函数内），索引只收包级类型 → `new(ProjectBoard)` / `&webauthnCredential{}` 解析不到。且这些调用是 `x.Sync(...)` / `base.RecreateTable(...)` 等迁移/schema 操作（`x` 是 `base.EngineMigration` 接口包装），按 `docs/2026-12-26-go-db-table-patterns.md` 的契约应作 schema 来源，不算业务表访问
  - 5 条动态：`table` ×2、`sequence`、`privateKeys`、`duplicatedIssueUsers`
- **45 条在业务 `models/` 里**
  - 约 15 条：局部变量声明类型没追到，如 `var locks LFSLockList`（`type LFSLockList []*LFSLock`）、`var attempts ActionRunAttemptList`、`var repos repo_model.RepositoryList` —— 类型就在同函数/同包，命名切片要取元素类型当模型
  - 10 条：`bean` —— `countBy := func(bean any) { ... Table(bean) ... }` 这类闭包参数，需要跨过程分析
  - 约 5 条：字面 SQL `Exec` 的 expression 记错，如 `Exec("UPDATE dbfs_meta SET ... WHERE id = ?", f.metaID)` 的 unresolved expression 记成了 `f.metaID` / `issue.RepoID` —— 需查 dataaccess 对字面 SQL Exec 的路径
  - 约 15 条：真动态（`tableName`、`table`、`beanOrTableName`、`deleteStmt` builder 等），应保留 unresolved
  - 噪声：`models/db/context.go:47` 的 `type m struct{}` + `SELECT 1`（无表 SQL 不该产出 table_name unresolved）

### Java vs Go 生态差异（为什么 Java 显得规整）

- Java：元数据声明式（`@TableName`、`BaseMapper<User>` 泛型、Mapper XML 字面 SQL），静态可读；RuoYi 这类脚手架又是代码生成器产物，天然整齐；Java 不规整的也只是 XML 动态标签 / `<include>` / `${}` / Provider 类，属覆盖度问题
- Go：无注解、接口隐式实现、ORM 靠反射 + 方法链；表名来源是字面 SQL / `TableName()` 方法 / NamingStrategy 派生（配置写在 `gorm.Open` 的 `NamingStrategy` 里，可能自定义）；链上下文顺着 `db.Model(...).Where(...)`、变量、事务回调传播，得做链/数据流追踪
- 结论：不是 Go「不规范」，是生态把表名写在运行时语义里；Java 好做在于声明是静态的

### 开源 Go 分析器 / 「轮子」评估

| 方向 | 工具 | 结论 |
|---|---|---|
| raw SQL 静态分析 | sqlvet（houqp）、SQLTy、fork sql0 | sqlvet 只认 raw SQL + gorm v1，不抽方法链模型表，已停更；SQLTy 只覆盖 pgx v5 / database/sql / sqlx / scany → 不能直接替代 |
| lint / 缺陷 | golangci-lint、staticcheck、revive、gocritic、gosec、govulncheck、nilaway | 规则/缺陷检查，不是结构抽取 |
| 图 / 依赖 | go-callvis、goda、deadcode、go-arch-lint、scip-go | 调用图/依赖/代码智能，不是表/流程抽取 |
| 通用匹配 | ast-grep、Semgrep、gogrep、CodeQL(Go) | 可当规则引擎，无类型感知或太重 |
| 官方基础设施（唯一真轮子） | `go/ast`、`go/types`、`go/packages`、`go/ssa`、`go/callgraph`、`go/analysis` | 能替换手搓的类型解析层（`parsers/go.mjs` 1553 行 + `resolver.mjs` 636 行 + `index.mjs` 404 行）；代价：需 Go 工具链（本机目前没装 go）、`go/packages` 依赖 `go list` + module cache/vendor（离线/缺依赖会失败）、要维护 Go helper 分发、大仓库全量 type-check 预计几十秒 |

结论：第三方没有能覆盖「ORM 表名 / 业务流抽取」的现成分析器；官方 x/tools 是唯一真轮子，但当前剩余缺口里真正需要它（跨过程 / SSA）的只有十几条 `any` 闭包，其余四十多条靠小修就能清。建议先补小洞，再按剩余量决定要不要上 Go helper。

### gin-vue-admin / RuoYi 剩余缺口

- gin-vue-admin unresolved 31（table_name 7、candidate 21、handler_binding 1、route_prefix 2）：`gormadapter.CasbinRule`（casbin 的 gorm 适配器，外部依赖无源码）、`var rules []gormadapter.CasbinRule`、`conditions`（局部 var 类型未追）、`tableName`（动态）
- RuoYi-vue-plus 剩 4 条：`FlwTaskMapper` / `FlwInstanceMapper` / `FlwHisTaskMapper` 的 default 方法里用 QueryBuilder 的真缺口

## 四、下一步建议（按性价比）

1. 先补五类小洞（不动引擎）：
   - 函数内局部 `type` 声明进索引
   - 局部变量声明类型追踪 + 命名切片类型取元素类型当模型（`var x XxxList` → `XxxList` → 元素 `*Xxx`）
   - 迁移/schema 操作归类为 schema 来源（`Sync / Sync2 / RecreateTable / AutoMigrate` 等，含接口包装 `base.EngineMigration`），不算业务访问
   - 字面 SQL `Exec` 的 unresolved expression 误报修掉
   - 无表 SQL（`SELECT 1` 等）不产出 table_name unresolved
2. 修完重扫再量；若剩的非动态缺口仍多，再装 Go 工具链做 `go/packages + go/types + go/ssa` helper 实测（方案见上），tree-sitter 留作回退
3. 大方向未完成项（见 `docs/2026-12-26-implementation-plan.md`）：M1 Mongo Repository 从 db 分离；M2 Go 其他写法（sqlx / pgx 字面 SQL、`go:embed` SQL、sqlc / ent / bun / GoFrame / Beego、GORM NamingStrategy / gen / 事务链）；M3 资源层（Redis / Kafka / HTTP·RPC / 定时入口）；M4 AI 闭环（ai-view → AI 生成 → 校验 → 回环 → view-model 落盘）；JSON Schema；AI 声明表匹配协议

## 五、复现

```bash
# 构建（PATH 无 mvn 时用 wrapper：~/.m2/wrapper/dists/apache-maven-3.10.2/.../bin/mvn）
mvn -DskipTests package
# 在项目根目录扫描
bin/atlas scan
```

- 参考文档：`docs/2026-12-26-go-db-table-patterns.md`、`docs/2026-12-26-java-db-table-patterns.md`、`docs/2026-12-26-service-flow-contract.md`、`docs/2026-12-26-implementation-plan.md`、`docs/2026-12-26-ai-contract.md`、`docs/2026-12-26-resource-patterns.md`
