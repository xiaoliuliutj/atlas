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

- 实体：function / method（按目录约定分层：handler→ENTRY、service/usecase→APPLICATION、domain→DOMAIN、infrastructure→INFRASTRUCTURE、pkg→SUPPORT）、struct / interface
- 调用边：同包函数、import 包函数（按 alias/importSource 定位目录）、方法（按 receiverType 匹配）
- 组件：`http_endpoint`（Hertz / gin / echo / chi / net-http 等路由，来自 `parseGoSource` 的 rawTriggers）、`db`（GORM 表读写）、`mq`（Kafka topic produce/consume）
- 资源：`table`、`topic`
- 文件：每个 `.go` 文件的解析状态（语言覆盖统计用）

依赖 `web-tree-sitter` + `tree-sitter-wasms`（WASM 版 Go 语法，无需本地编译）。
