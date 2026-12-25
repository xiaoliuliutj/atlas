# Java 数据库表访问常见写法清单 + AI 声明表 → 代码层匹配协议（2026-12-26）

> 配套 `docs/2026-12-26-service-flow-contract.md`；Go 版见 `docs/2026-12-26-go-db-table-patterns.md`。
> 目的 1：把 Java 项目里「表名从哪来、怎么被访问」的常见写法列成册，作为代码层确定性抽取的覆盖清单。
> 目的 2：约定「AI 层声明 service 使用了哪些表 → 代码层做匹配/校验」的协议。

## 一、Java 数据库表访问常见写法

### A. MyBatis / MyBatis-Plus

1. **Mapper XML 语句**（`<select|insert|update|delete id="...">`）
   - 表名来自 SQL 文本：`FROM` / `JOIN` / `INTO` / `UPDATE`
   - 文件位置不固定：`resources/mapper/**`、`resources/dao/**`、`resources/com/xxx/**`，按内容 `<mapper namespace="...">` 识别，不能只看路径/文件名
   - `<sql id="...">` 片段用 `<include refid="..."/>` 复用，需要展开聚合后再抽表
   - 动态标签 `<if> <choose> <where> <set> <trim> <foreach>` 里的表名也要抽
   - `database.table`、`` `table` ``、别名 `t`、子查询、UNION、JOIN 多表
   - `${tableName}` 这类字符串替换：动态表名 → 进 unresolved，不猜
2. **Mapper 注解 SQL**
   - `@Select/@Insert/@Update/@Delete("...")`、数组形式 `@Select({"<script>", ...})`
   - `@SelectProvider/@InsertProvider/@UpdateProvider/@DeleteProvider`：SQL 由 provider 类拼装 → unresolved（或识别 provider 源码）
3. **MyBatis-Plus 通用 CRUD**
   - Mapper 接口 `extends BaseMapper<Entity>`：表名来自实体类
   - `@TableName("t_user")` / `@TableName(value = "t_user", schema = "...")`
   - 没写 `@TableName`：按默认驼峰转下划线（`UserInfo` → `user_info`）+ 全局 `table-prefix`
   - `IService<T>` / `ServiceImpl<M, T>` 的 `save/updateById/removeById/list/page` 等 → 实体表
   - `QueryWrapper/LambdaQueryWrapper` 调 `selectList/selectById` 等 → 实体表；`.last()/.apply()/.inSql()` 自带 SQL 片段里的表单独抽
   - 动态表名插件（`TableNameHandler`、`DynamicTableNameParser`）→ 逻辑表名 + 标记动态
4. **MyBatis XML 之外的配置文件**：`orm.xml`、`mybatis-config.xml`（`<typeAliases>` 不影响表；`<mappers>` 指向 XML 文件）

### B. JPA / Hibernate / Spring Data JPA

1. `@Entity` + `@Table(name = "t_user")`；不写 `@Table` 时按 `@Entity(name)` / 类名 + 命名策略（默认驼峰转下划线）
2. `@JoinTable(name = "...")`、`@CollectionTable(name = "...")` 关联表
3. Repository 接口 `extends JpaRepository<Entity, ID>`：派生查询 `findByXxx` → 实体表
4. `@Query("from Entity e where ...")`：JPQL 用的是实体名不是表名，需映射到 `@Table`；`nativeQuery = true` 时按真实 SQL 抽
5. `EntityManager.createNativeQuery("...")` → 原生 SQL；`createQuery("from Entity")` → 实体映射
6. `@NamedQuery(name, query)` / `orm.xml` 命名查询；HQL 同理

### C. JDBC / JdbcTemplate / JdbcClient

- `jdbcTemplate.query("select ... from t_table")`、`update("insert into ...")`、`queryForObject`、`batchUpdate`
- `NamedParameterJdbcTemplate` 同上
- SQL 来自常量/拼接：常量可解析就解析，`"select * from " + table` → unresolved
- `@Value("classpath:sql/xxx.sql")` 外部 SQL 文件同样要扫
- `Statement/PreparedStatement.execute...("...")` 字面量 SQL

### D. 其他 ORM / SQL 构建器

- **JOOQ**：`DSL.table("t_user")`、`DSL.name("t_user")`、生成的 `T_USER` 常量（对应 INSERT/UPDATE/SELECT 表）
- **QueryDSL**：`QUser.user` 实体 → 映射 `@Entity/@Table`
- **JDBI**：`@SqlQuery/@SqlUpdate` 注解 SQL、Handlebars 模板
- **Spring Data JDBC**：`@Table(name = "...")`
- **Hibernate 原生 SQL / 存储过程**：`CallableStatement`、`{call proc(...)}`（记外部过程名）
- **Mongo / Elasticsearch 等非 SQL 访问**：`@Document(indexName=...)`、Mongo Repository → 标为 mongo/es 附件，不混进 SQL db

### E. 表名声明来源补充

- Flyway / Liquibase `V*__*.sql`、`schema.sql`：用于校验「抽到的表在 schema 里是否存在」
- 视图 `CREATE VIEW`、表别名、分库分表逻辑表名（ShardingSphere 逻辑表）
- SQL 注释、MyBatis 注释、hint 里的表名（`/* table */`）不该计入

## 二、抽取结果的归一化与校验规则

- 归一化：去反引号/双引号，转小写；保留 `schema.table` 原样并额外记一个短名；别名、子查询别名不算表
- `information_schema.*`、`mysql.*`、`pg_catalog.*` 等系统 schema 视为系统表，**不进入业务表清单**（可进附件/标注为 system）
- 抽到但不在 schema 文件里的表：进入 `unresolved` / 可疑清单，不静默保留
- 默认命名策略（驼峰→下划线、表前缀）产出的表名要标 `derived` 与置信度，别和字面 SQL 同权
- 动态表名（`${}`、拼接、插件）一律进 `unresolved`，记下代码锚点

## 三、AI 层声明表 → 代码层匹配协议

思路：**AI 层先声明「这个 service / 业务步骤用到了哪些表」，代码层拿声明去匹配代码里的真实访问点**，而不是代码抽到什么 AI 就认什么。

### 输入（AI → 代码层）

```json
{
  "serviceId": "class:com.x.OrderServiceImpl",
  "stepId": "step-lock-stock",
  "claimedTables": ["oms_order", "oms_order_item"]
}
```

### 代码层匹配结果

```json
{
  "serviceId": "class:com.x.OrderServiceImpl",
  "claimed": ["oms_order", "oms_order_item"],
  "matched": [
    { "table": "oms_order", "operation": "write", "via": "mybatis-xml", "anchors": ["...:123"], "evidence": "UPDATE oms_order ..." }
  ],
  "missing": ["oms_order_item"],
  "extra": ["oms_order_operate_history"]
}
```

### 规则

- **matched**：声明表在该 service 的锚点集合里找到（SQL、Mapper、实体默认名等），带操作类型与证据锚点
- **missing**：AI 声明了但代码层找不到 → 标 `unverified`，提示 AI 重新读源码或修正；找不到就说明声明可能是编的
- **extra**：代码里找到了但 AI 没声明的表 → 反馈给 AI 补步骤 / 补附件，不静默忽略
- 匹配优先精确名；其次按已注册的命名约定（驼峰/下划线、表前缀）做派生匹配，结果标 `derived` 与置信度；仍有歧义进 `unresolved`
- 一个 service 多次访问同一张表：合并表项，保留全部 anchors 与 read/write 合并
- AI 声明的表若不存在于 schema/代码任何锚点 → `refuted`，不允许进入最终业务流

## 四、现状差距（对应 2026-12-26 评估）

- 已有：MyBatis XML 字面 SQL、`@Select` 等注解 SQL、MyBatis-Plus 部分、MyBatis XML 表资源
- 缺：按 `<mapper>` 内容识别 XML（当前只认 `/mapper/` 或文件名含 mapper，漏了 `dao/*.xml`）、`<include>` 展开、`${}` 动态表标记、schema 前缀不外泄、Mongo Repository 区分、JPA/JdbcTemplate/JOOQ 等后续按需补
- 先修 A.1/A.2（MyBatis 系）即可覆盖 mall / ruoyi-cloud 这类项目的主要表访问
