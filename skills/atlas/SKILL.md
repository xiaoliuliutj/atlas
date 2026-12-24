---
name: atlas
description: 用星图 Atlas 分析 Go 项目的结构与业务流；首次接入时做"风格差分"，产出适配包（约定、差异脚本、夹具、预期），并由独立上下文的审核者纠偏一次。适用于项目里有 .atlas/ 目录，或用户要梳理接口、调用链、数据表、变更影响时。
---

# Atlas 适配技能

## 两个角色

- **分析者**（你）：读项目，产出适配包，声明预期。
- **审核者**：独立上下文的另一个 AI，只看适配包和 `atlas check` 的实测输出，不看你的推理。它最多驳回一次。

## 首次读取：风格差分

1. 运行 `atlas scan`（没有约定时用内置插件），再看 `atlas check --json`。
2. 把调用点按"被调符号 + 参数形状"聚类，每类看 3 个样本。
3. 每个聚类对照常见写法（`atlas-adapters/go/README.md` 里的约定与插件），列出差异项：接收者来源、包装、参数位置、方法名、表名来源、目录分层。
4. 每个差异项给出适配：能用约定表达的写进 `.atlas/conventions.yaml`；约定表达不了的写 `.atlas/adapters/*.mjs`。脚本只做归一化，不做抽取。

## 适配包

| 文件 | 内容 |
|---|---|
| `.atlas/conventions.yaml` | 约定：接收者类型、方法名集合、参数位置、注册符号、目录先验、符号例外 |
| `.atlas/adapters/*.mjs` | 差异脚本：`rootType` / `unwrapHandler` / `modelTableName` 三个钩子，只读沙箱里执行 |
| `.atlas/adapters/fixtures.json` | 夹具：真实调用点（file、line）加期望结果（kind、table、handler、path…） |
| `.atlas/expectations.yaml` | 预期：每条约定 / 脚本的 `kind`、`id`、`expectHits` 和依据 |

预期命中数锚在聚类规模上，不凭空估。

## 纠偏闭环

1. 分析者写完适配包，运行 `atlas scan` 和 `atlas check --json`。
2. 交给审核者。审核者核对：预期与实际命中数、未匹配样本、夹具、过度匹配、对无关结果的误伤。
3. 审核者要么放行（`atlas check --record pass --note "..."`），要么驳回（`--record veto --note "..."`），驳回时必须指出具体的未匹配样本。
4. 驳回后分析者修订一次，再跑 `atlas scan` 和 `atlas check`。
5. **第二次必须放行。** 放行时运行 `atlas check --record pass --mark-unhandled`，把没处理成功的形状写进 `.atlas/unhandled.json` 和 `.atlas/unhandled.md`。

## 交给人

把三样东西一起交出去：差异清单（这个项目和常见写法有哪几处不同）、适配包、审核记录。人审核的是"这些差异对不对"和适配代码本身。

## 规则

- 看不到的字符串不猜。推不出来的表名、topic、前缀进未解决项，不编造。
- 结构性事实（调用边、handler 绑定、表名解析）由代码层负责，AI 不覆盖。
- 约定优先于脚本：能用数据表达的，不写代码。
- 每条约定和脚本都要有夹具或预期命中数，否则 `atlas check` 证明不了它对。
