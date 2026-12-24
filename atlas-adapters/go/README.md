# 星图 Atlas · Go 外部语言适配器（demo）

把 Go 项目交给 Atlas 的「外部适配器协议」：子进程 stdout 每行一个 JSON，由 `atlas scan` 读入。

## 用法

```bash
# 1) 安装依赖（一次性）
cd atlas-adapters/go
npm install

# 2) 在目标 Go 项目根目录初始化，编辑 .atlas/config.yaml，把适配器加到 adapters.external
node bin/atlas.mjs init --project <go-project>
```

`.atlas/config.yaml`：

```yaml
adapters:
  external:
    - node E:/lhx/atlas/atlas-adapters/go/atlas-go.mjs
```

```bash
# 3) 扫描（适配器会在项目根目录执行，自动拿到 ATLAS_PROJECT）
node bin/atlas.mjs scan --project <go-project>
node bin/atlas.mjs serve --project <go-project>
```

## 产出

- 实体：function / method（按目录约定分层：handler→ENTRY、service/usecase→APPLICATION、domain→DOMAIN、infrastructure→INFRASTRUCTURE、pkg→SUPPORT）、struct / interface、闭包回调（callback）
- 调用边：同包函数、import 包函数（按 alias/importSource 定位目录）、方法（按 receiverType 匹配，跨文件字段/包级变量类型可解析）、接口方法→同名实现兜底、闭包回调
- 组件：`http_endpoint`（Hertz / gin / echo / chi / net-http 等路由，支持分组前缀变量/链式分组/常量路径；handler 按 receiver 类型精确绑定）、`rpc`（Kitex 服务端入口；Kitex 客户端调用生成 rpc 组件并定向到目标服务入口）、`scheduler`（robfig/cron AddFunc/AddJob/Schedule、gocron Every.Do）、`db`（GORM 表读写：Table/Model 链、TableName() 映射、常量表名、链式变量 `q := db.Model(...)` 后续调用）、`mq`（Kafka produce/consume：segmentio/kafka-go、sarama、自定义包装器；常量 topic 解析；NewReader/NewWriter 配置 topic 跟踪）
- 资源：`table`、`topic`
- 文件：每个 `.go` 文件的解析状态（语言覆盖统计用）

依赖 `web-tree-sitter` + `tree-sitter-wasms`（WASM 版 Go 语法，无需本地编译）。
