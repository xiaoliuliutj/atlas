package com.atlas.cli;

import com.atlas.ai.AiAnnotator;
import com.atlas.contract.FlowDetailDto;
import com.atlas.contract.FlowSummaryDto;
import com.atlas.contract.NodeDetailDto;
import com.atlas.server.AtlasService;
import com.atlas.server.HttpApiServer;
import com.atlas.server.McpServer;
import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.CommitInfo;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.FunctionalChange;
import com.atlas.spi.model.VirtualRef;
import com.atlas.store.AtlasStore;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import picocli.CommandLine.Parameters;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;

@Command(
        name = "atlas",
        mixinStandardHelpOptions = true,
        version = "atlas 0.1.0 (demo)",
        description = "星图 Atlas - AI 外接上下文库（语言无关的代码结构 / 业务流分析器，语言适配器可插拔）",
        subcommands = {
                AtlasCli.InitCmd.class,
                AtlasCli.ScanCmd.class,
                AtlasCli.AnnotateCmd.class,
                AtlasCli.CheckCmd.class,
                AtlasCli.ReconCmd.class,
                AtlasCli.LearnCmd.class,
                AtlasCli.BriefCmd.class,
                AtlasCli.FlowsCmd.class,
                AtlasCli.NodeCmd.class,
                AtlasCli.ServeCmd.class,
                AtlasCli.McpCmd.class,
                AtlasCli.HistoryCmd.class,
                AtlasCli.ImpactCmd.class,
                AtlasCli.RelatedCmd.class,
                AtlasCli.LinkCmd.class,
                AtlasCli.UnlinkCmd.class,
                AtlasCli.VirtualCmd.class,
                AtlasCli.ChangeCmd.class,
                AtlasCli.CardsCmd.class,
                AtlasCli.ExportCmd.class
        })
public class AtlasCli implements Runnable {

    @Override
    public void run() {
        CommandLine.usage(this, System.out);
    }

    public static void main(String[] args) {
        int code = new CommandLine(new AtlasCli()).execute(args);
        System.exit(code);
    }

    static Path resolveProject(Path opt) {
        if (opt != null) return opt.toAbsolutePath().normalize();
        Path cwd = Path.of("").toAbsolutePath().normalize();
        Path cur = cwd;
        for (int i = 0; i < 6 && cur != null; i++) {
            if (Files.exists(cur.resolve(".atlas")) || Files.exists(cur.resolve(".git"))) return cur;
            cur = cur.getParent();
        }
        return cwd;
    }

    @Command(name = "init", description = "初始化项目内的 .atlas 目录与配置")
    static class InitCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasStore store = new AtlasStore(root);
                store.init();
                System.out.println("✓ 已初始化 " + store.atlasDir());
                System.out.println("  - config.yaml      项目级配置（可提交）");
                System.out.println("  - overrides.yaml   人工修正（可提交）");
                System.out.println("  - facts/ model/    扫描产物（已写入 .atlas/.gitignore）");
                System.out.println("下一步: atlas scan");
            } catch (Exception e) {
                System.err.println("初始化失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "scan", description = "扫描项目并生成上下文模型")
    static class ScanCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;
        @Option(names = "--json", description = "JSON 输出")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                ScanRunner.ScanSummary s = new ScanRunner().run(root);
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(s));
                    return;
                }
                System.out.println("✓ 扫描完成  project=" + s.project + "  耗时=" + s.durationMs + "ms");
                StringBuilder langSb = new StringBuilder();
                for (var l : s.languages) {
                    if (langSb.length() > 0) langSb.append(" | ");
                    langSb.append(l.lang).append(" ").append(l.files).append("文件(已解析 ").append(l.parsed).append(", 未解析 ").append(l.unparsed).append(")");
                }
                System.out.println("  语言: " + langSb);
                System.out.println("  服务: " + s.services + " | 实体: " + s.entities + "（方法 " + s.methods + "）| 边: " + s.edges);
                System.out.println("  组件: " + s.components + " " + s.componentsByKind);
                System.out.println("  业务流: " + s.flows + " | 资源: " + s.resources);
                if (s.unresolved > 0) System.out.println("  未解决项: " + s.unresolved + "（见 .atlas/facts/unresolved.jsonl，可用 overrides / AI patches 处理）");
                if (s.aiAnnotations > 0) System.out.println("  AI 语义标注: " + s.aiAnnotations + " 条（来自 .atlas/ai/annotations.json）");
                if (s.coverage != null && !s.coverage.isEmpty()) System.out.println("  约定覆盖度: " + s.coverage.getOrDefault("source", "") + "（见 .atlas/model/coverage.json）");
                System.out.println("  输出: " + root.resolve(".atlas").resolve("model") + "/graph.json, flows.json");
            } catch (Exception e) {
                System.err.println("扫描失败: " + e.getMessage());
                e.printStackTrace(System.err);
                System.exit(1);
            }
        }
    }

    @Command(name = "check", description = "适配包核对：预期命中数、夹具、未处理项、审核轮次（最多驳回一次）")
    static class CheckCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;
        @Option(names = "--json", description = "以 JSON 输出")
        boolean json;
        @Option(names = "--record", description = "记录一次审核结论：pass 或 veto")
        String record;
        @Option(names = "--note", description = "审核意见（配合 --record）")
        String note;
        @Option(names = "--mark-unhandled", description = "把未处理成功的形状写入 .atlas/unhandled.json / unhandled.md")
        boolean markUnhandled;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasCheck check = new AtlasCheck();
                if (record != null && !record.isBlank()) {
                    if (!"pass".equalsIgnoreCase(record) && !"veto".equalsIgnoreCase(record)) {
                        System.err.println("--record 只能是 pass 或 veto");
                        System.exit(1);
                    }
                    check.record(root, record.toLowerCase(), note);
                }
                AtlasCheck.Result r = check.run(root);
                if (markUnhandled) check.markUnhandled(root, r);
                System.out.print(json ? check.json(r) + "\n" : check.text(r));
                if (!r.ok()) System.exit(1);
            } catch (Exception e) {
                System.err.println("核对失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "recon", description = "侦察：调用点按被调符号 + 参数形状聚类，连同候选与未解决项写入 .atlas/recon.json")
    static class ReconCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;
        @Option(names = "--json", description = "以 JSON 输出摘要")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasRecon.Result r = new AtlasRecon().run(root);
                if (json) {
                    Map<String, Object> out = new LinkedHashMap<>();
                    out.put("file", r.file.toString());
                    out.put("clusters", r.clusters);
                    out.put("callPoints", r.callPoints);
                    out.put("candidates", r.candidates);
                    out.put("unresolved", r.unresolved);
                    out.put("adapters", r.adapters);
                    System.out.println(AtlasStore.json().writeValueAsString(out));
                    return;
                }
                System.out.println("✓ 侦察完成 → " + r.file);
                System.out.println("  适配器: " + String.join(" | ", r.adapters));
                System.out.println("  聚类 " + r.clusters + " 个（调用点 " + r.callPoints + " 处）| 候选 " + r.candidates
                        + " 类 | 未解决项 " + r.unresolved + " 项");
                if (!r.top.isEmpty()) {
                    System.out.println("  数量最多的聚类:");
                    for (com.fasterxml.jackson.databind.JsonNode c : r.top) {
                        com.fasterxml.jackson.databind.JsonNode s = c.path("samples").path(0);
                        System.out.println("    " + c.path("count").asInt() + "  " + c.path("key").asText()
                                + "  " + s.path("file").asText() + ":" + s.path("line").asInt());
                    }
                }
            } catch (Exception e) {
                System.err.println("侦察失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "learn", description = "校验 .atlas/conventions.yaml，并给出每条约定在侦察结果里认领的聚类规模（供填 .atlas/expectations.yaml）")
    static class LearnCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;
        @Option(names = "--json", description = "以 JSON 输出")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasLearn learn = new AtlasLearn();
                AtlasLearn.Result r = learn.run(root);
                System.out.print(json ? learn.json(r) + "\n" : learn.text(r));
                if (!r.ok()) System.exit(1);
            } catch (Exception e) {
                System.err.println("learn 失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "brief", description = "变更影响包：按 git 范围找出受影响的业务流、表、外部系统，写入 .atlas/ai/packs/impact.json")
    static class BriefCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;
        @Option(names = "--diff", required = true, description = "git 范围（如 HEAD~1..HEAD、main...HEAD）")
        String diff;
        @Option(names = "--json", description = "以 JSON 输出影响包")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasBrief brief = new AtlasBrief();
                AtlasBrief.Result r = brief.run(root, diff);
                System.out.print(json ? brief.json(r) + "\n" : brief.text(r));
            } catch (Exception e) {
                System.err.println("生成影响包失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "annotate", description = "AI 语义层：--emit 生成语义标注的证据包，--apply 校验并入库语义标注；不带参数时按 provider 生成 .atlas/ai/annotations.json")
    static class AnnotateCmd implements Runnable {
        @Option(names = {"--project", "-p"}, description = "项目根目录（默认当前目录）")
        Path project;
        @Option(names = "--provider", description = "AI provider：openai（OpenAI 兼容端点，读 config ai.* 配置）或 file:<annotations.json>（离线/已审核标注）")
        String provider;
        @Option(names = "--emit", description = "生成语义标注的证据包到 .atlas/ai/packs/（业务流、表模型、外部依赖，每条带证据哈希）")
        boolean emit;
        @Option(names = "--apply", description = "校验 .atlas/ai/semantics.json 的证据引用和哈希后写入 .atlas/ai/annotations.json")
        boolean apply;
        @Option(names = "--json", description = "以 JSON 输出摘要")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                if (emit && apply) {
                    System.err.println("--emit 和 --apply 不能同时使用");
                    System.exit(1);
                }
                if (emit) {
                    AtlasSemantics.EmitResult e = new AtlasSemantics().emit(root);
                    System.out.println("✓ 证据包已生成 → " + e.dir);
                    System.out.println("  业务流 " + e.flows + " | 表模型 " + e.objects + " | 外部依赖 " + e.externals);
                    System.out.println("  下一步：读证据包，把语义写进 .atlas/ai/semantics.json（evidence 和 evidenceHash 原样照抄），再运行 atlas annotate --apply");
                    return;
                }
                if (apply) {
                    AtlasSemantics.ApplyResult a = new AtlasSemantics().apply(root);
                    System.out.println("✓ 语义标注已写入 " + a.file);
                    System.out.println("  入库 " + a.applied + " 条（其中过期 " + a.stale + " 条）| 拒绝 " + a.rejected + " 条");
                    for (String x : a.rejections) System.out.println("   - " + x);
                    if (a.rejected > 0) System.exit(1);
                    return;
                }
                AtlasStore store = new AtlasStore(root);
                store.init();
                var graph = store.loadGraph();
                AtlasConfig config = store.readConfig();
                AiAnnotator.Result r = new AiAnnotator().run(root, graph, config, provider);
                store.writeAiAnnotations(r.annotations);
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(r.annotations));
                    return;
                }
                var a = r.annotations;
                System.out.println("✓ AI 语义标注已写入 " + store.aiAnnotationsPath());
                System.out.println("  provider=" + a.provider + (a.model == null ? "" : " model=" + a.model)
                        + " | 包提示 " + (a.packages == null ? 0 : a.packages.size())
                        + " | 实体提示 " + (a.entities == null ? 0 : a.entities.size())
                        + " | 组件 " + (a.components == null ? 0 : a.components.size())
                        + " | 资源 " + (a.resources == null ? 0 : a.resources.size())
                        + " | 入口 " + (a.entries == null ? 0 : a.entries.size())
                        + " | 补丁 " + (a.patches == null ? 0 : a.patches.size())
                        + " | 规则 " + (a.rules == null ? 0 : a.rules.size()));
                if (r.warnings != null && !r.warnings.isEmpty()) {
                    System.out.println("  校验告警 " + r.warnings.size() + " 条：");
                    for (String w : r.warnings) System.out.println("   - " + w);
                }
                System.out.println("  重新运行 atlas scan 即可合并标注（优先级：人工 overrides > AI 标注 > 适配器默认）");
            } catch (Exception e) {
                System.err.println("AI 标注失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "flows", description = "查询业务流", subcommands = {FlowsListCmd.class, FlowsShowCmd.class})
    static class FlowsCmd implements Runnable {
        @CommandLine.Spec
        CommandLine.Model.CommandSpec spec;

        @Override
        public void run() {
            spec.commandLine().usage(System.out);
        }
    }

    @Command(name = "list", description = "列出业务流")
    static class FlowsListCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--domain")
        String domain;
        @Option(names = "--kind")
        String kind;
        @Option(names = "--read-write")
        String readWrite;
        @Option(names = "--limit", defaultValue = "200")
        int limit;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                List<FlowSummaryDto> list = svc.listFlows(null, domain, kind, readWrite);
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(list));
                    return;
                }
                System.out.println(String.format("%-11s %-5s %-18s %-26s %s", "ID", "KIND", "DOMAIN", "NAME", "TRIGGER"));
                int n = 0;
                for (FlowSummaryDto f : list) {
                    if (n++ >= limit) break;
                    System.out.println(String.format("%-11s %-5s %-18s %-26s %s", f.id, safe(f.kind), cut(f.domain, 18), cut(f.name, 26), f.trigger));
                }
                System.out.println("共 " + list.size() + " 条（显示 " + Math.min(limit, list.size()) + "）");
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "show", description = "查看业务流详情（可多选：id1,id2）")
    static class FlowsShowCmd implements Runnable {
        @Parameters(index = "0", description = "业务流 id（逗号分隔可多选）")
        String ids;
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                List<FlowDetailDto> details = new ArrayList<>();
                for (String id : ids.split(",")) {
                    FlowDetailDto d = svc.getFlowDetail(id.trim());
                    if (d != null) details.add(d);
                }
                if (details.isEmpty()) {
                    System.err.println("未找到业务流: " + ids);
                    System.exit(1);
                }
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(details));
                    return;
                }
                for (FlowDetailDto d : details) {
                    Flow f = d.flow;
                    System.out.println("=== " + f.name + "  [" + f.id + "]");
                    System.out.println("  kind=" + f.kind + " | service=" + f.service + " | domain=" + f.domain + " | " + f.readWrite + " | confidence=" + f.confidence);
                    System.out.println("  trigger: " + f.trigger);
                    if (f.aliases != null && !f.aliases.isEmpty()) System.out.println("  aliases: " + f.aliases);
                    if (f.subflows != null && !f.subflows.isEmpty()) System.out.println("  subflows: " + f.subflows);
                    System.out.println("  -- 业务节点（" + d.entities.size() + "）--");
                    for (CodeEntity e : d.entities) {
                        System.out.println("    [" + e.layer + "] " + e.qualifiedName + "  @ " + e.location);
                    }
                    System.out.println("  -- 折叠组件（" + d.components.size() + "）--");
                    for (Component c : d.components) {
                        System.out.println("    [" + c.kind + "] " + c.name + "  " + c.attributes);
                    }
                    System.out.println("  -- 证据 --");
                    if (f.evidence != null) for (var ev : f.evidence) {
                        System.out.println("    " + ev.file + ":" + ev.line + "  (" + ev.rule + ") " + ev.detail);
                    }
                    System.out.println();
                }
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "node", description = "查看节点详情（实体或组件）")
    static class NodeCmd implements Runnable {
        @Parameters(index = "0", description = "节点 id")
        String id;
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                NodeDetailDto d = svc.nodeDetail(id);
                if (d == null) {
                    System.err.println("未找到节点: " + id);
                    System.exit(1);
                }
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(d));
                    return;
                }
                System.out.println("node " + d.id + " (" + d.type + ")");
                if (d.entity != null) {
                    System.out.println("  " + d.entity.qualifiedName + " | layer=" + d.entity.layer + " | role=" + d.entity.role + " | " + d.entity.location);
                    System.out.println("  evidence=" + d.entity.evidence.size());
                }
                if (d.component != null) {
                    System.out.println("  [" + d.component.kind + "] " + d.component.name + " | service=" + d.component.service + " | " + d.component.location);
                    System.out.println("  attributes=" + d.component.attributes);
                }
                System.out.println("  所属业务流: " + d.flowIds);
                for (FlowSummaryDto f : d.flows) System.out.println("    - " + f.id + " " + f.name);
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "serve", description = "启动本地 HTTP API 服务")
    static class ServeCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--port", defaultValue = "0", description = "端口（0=用配置，默认 47890）")
        int port;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasStore store = new AtlasStore(root);
                AtlasConfig cfg = store.readConfig();
                AtlasService svc = AtlasService.load(root);
                int p = port > 0 ? port : (cfg.server == null ? 47890 : cfg.server.port);
                String host = cfg.server == null || cfg.server.host == null ? "127.0.0.1" : cfg.server.host;
                HttpApiServer server = new HttpApiServer(svc, host, p, () -> {
                    ScanRunner.ScanSummary s = new ScanRunner().run(root);
                    AtlasStore st = new AtlasStore(root);
                    svc.reload(root, st.loadGraph(), st.loadFlows());
                    return s;
                });
                server.start();
                System.out.println("星图 Atlas API: http://" + host + ":" + server.port() + "/api/v0  （看板: http://" + host + ":" + server.port() + "/）");
                Runtime.getRuntime().addShutdownHook(new Thread(server::stop));
                new CountDownLatch(1).await();
            } catch (Exception e) {
                System.err.println("启动失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "mcp", description = "启动 MCP stdio 服务（供 AI 客户端接入）")
    static class McpCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                new McpServer(svc).serve(System.in, System.out);
            } catch (Exception e) {
                System.err.println("MCP 启动失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    // ================= 迁自 bizctx 的原有 CLI 能力 =================

    @Command(name = "history", description = "变更历史：节点（按所在文件）关联的 Git 提交 + 功能级变更")
    static class HistoryCmd implements Runnable {
        @Parameters(index = "0", description = "节点 id（实体/组件）")
        String id;
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                Map<String, Object> h = svc.history(id);
                if (h == null) {
                    System.err.println("未找到节点: " + id);
                    System.exit(1);
                }
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(h));
                    return;
                }
                System.out.println("history " + id + "  file=" + h.get("file"));
                @SuppressWarnings("unchecked") List<CommitInfo> cs = (List<CommitInfo>) h.get("commits");
                System.out.println("  Git 提交 (" + cs.size() + ")");
                for (CommitInfo c : cs) System.out.println("    " + shortHash(c.hash) + "  " + c.date + "  " + c.author + "  " + c.subject);
                @SuppressWarnings("unchecked") List<FunctionalChange> fc = (List<FunctionalChange>) h.get("changes");
                System.out.println("  功能级变更 (" + fc.size() + ")");
                for (FunctionalChange c : fc) System.out.println("    [" + c.id + "] " + c.title + (c.intent == null ? "" : " — " + c.intent));
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "impact", description = "影响面：谁调用了它 / 继承了它 / 以它为入口（反向依赖）")
    static class ImpactCmd implements Runnable {
        @Parameters(index = "0", description = "节点 id")
        String id;
        @Option(names = "--depth", defaultValue = "3")
        int depth;
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                Map<String, Object> m = svc.impact(id, depth);
                if (m == null) {
                    System.err.println("未找到节点: " + id);
                    System.exit(1);
                }
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(m));
                    return;
                }
                @SuppressWarnings("unchecked") List<Map<String, Object>> nodes = (List<Map<String, Object>>) m.get("nodes");
                @SuppressWarnings("unchecked") List<FlowSummaryDto> flows = (List<FlowSummaryDto>) m.get("flows");
                System.out.println("impact " + id + "  depth=" + depth + "  影响节点=" + nodes.size() + "  波及业务流=" + flows.size());
                for (Map<String, Object> n : nodes) {
                    System.out.println("  [d" + n.get("depth") + "] " + n.get("name") + "  (" + n.get("kind") + " · " + n.get("location") + ")");
                }
                for (FlowSummaryDto f : flows) System.out.println("  flow " + f.id + "  " + f.name);
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "related", description = "关联：虚索引里提到该节点的软引用 + 所在业务流")
    static class RelatedCmd implements Runnable {
        @Parameters(index = "0", description = "节点 id")
        String id;
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                Map<String, Object> m = svc.related(id);
                if (m == null) {
                    System.err.println("未找到节点: " + id);
                    System.exit(1);
                }
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(m));
                    return;
                }
                @SuppressWarnings("unchecked") List<VirtualRef> refs = (List<VirtualRef>) m.get("refs");
                @SuppressWarnings("unchecked") List<FlowSummaryDto> flows = (List<FlowSummaryDto>) m.get("flows");
                System.out.println("related " + id + "  虚索引=" + refs.size() + "  业务流=" + flows.size());
                for (VirtualRef r : refs) {
                    System.out.println("  [" + r.kind + "] " + safe(r.label) + "  " + r.from + " ↔ " + r.to + (r.note == null ? "" : "  // " + r.note));
                }
                for (FlowSummaryDto f : flows) System.out.println("  flow " + f.id + "  " + f.name);
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "link", description = "新增虚索引（一跳软引用）：change_pair / concept / note")
    static class LinkCmd implements Runnable {
        @Parameters(index = "0", description = "from（节点 id / 文件 / 流 id）")
        String from;
        @Parameters(index = "1", description = "to（节点 id / 文件 / 流 id）")
        String to;
        @Option(names = "--kind", defaultValue = "change_pair")
        String kind;
        @Option(names = "--label")
        String label;
        @Option(names = "--note")
        String note;
        @Option(names = {"--project", "-p"})
        Path project;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasStore store = new AtlasStore(root);
                List<VirtualRef> refs = store.loadVirtualRefs();
                VirtualRef r = new VirtualRef();
                r.id = "vr-" + UUID.randomUUID().toString().substring(0, 8);
                r.kind = kind;
                r.from = from;
                r.to = to;
                r.label = label;
                r.note = note;
                r.createdAt = Instant.now().toString();
                refs.add(r);
                store.saveVirtualRefs(refs);
                System.out.println("✓ 已添加虚索引 " + r.id + " [" + r.kind + "] " + from + " ↔ " + to + "（共 " + refs.size() + " 条）");
            } catch (Exception e) {
                System.err.println("添加失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "unlink", description = "删除虚索引")
    static class UnlinkCmd implements Runnable {
        @Parameters(index = "0", description = "虚索引 id")
        String id;
        @Option(names = {"--project", "-p"})
        Path project;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasStore store = new AtlasStore(root);
                List<VirtualRef> refs = store.loadVirtualRefs();
                boolean removed = refs.removeIf(r -> id.equals(r.id));
                if (!removed) {
                    System.err.println("未找到虚索引: " + id);
                    System.exit(1);
                }
                store.saveVirtualRefs(refs);
                System.out.println("✓ 已删除虚索引 " + id + "（剩 " + refs.size() + " 条）");
            } catch (Exception e) {
                System.err.println("删除失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "virtual", description = "列出虚索引（change_pair / concept / note）")
    static class VirtualCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                List<VirtualRef> refs = svc.virtualRefs();
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(refs));
                    return;
                }
                System.out.println("虚索引（" + refs.size() + "）");
                for (VirtualRef r : refs) {
                    System.out.println("  " + r.id + " [" + r.kind + "] " + safe(r.label) + "  " + r.from + " ↔ " + r.to);
                    if (r.note != null && !r.note.isBlank()) System.out.println("      // " + r.note);
                }
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "change", description = "功能级变更（需求/意图）补记", subcommands = {ChangeAddCmd.class, ChangeListCmd.class})
    static class ChangeCmd implements Runnable {
        @CommandLine.Spec
        CommandLine.Model.CommandSpec spec;

        @Override
        public void run() {
            spec.commandLine().usage(System.out);
        }
    }

    @Command(name = "add", description = "补记一条功能级变更（写入 .atlas/cards/changes.yml）")
    static class ChangeAddCmd implements Runnable {
        @Option(names = "--title", required = true, description = "变更标题")
        String title;
        @Option(names = "--intent", description = "需求/意图")
        String intent;
        @Option(names = "--files", split = ",", description = "影响文件（逗号分隔）")
        List<String> files;
        @Option(names = "--commits", split = ",", description = "关联提交 hash（逗号分隔）")
        List<String> commits;
        @Option(names = {"--project", "-p"})
        Path project;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasStore store = new AtlasStore(root);
                List<FunctionalChange> list = store.loadFunctionalChanges();
                FunctionalChange c = new FunctionalChange();
                c.id = "ch-" + UUID.randomUUID().toString().substring(0, 8);
                c.title = title;
                c.intent = intent;
                if (files != null) c.files.addAll(files);
                if (commits != null) c.commits.addAll(commits);
                c.source = "manual";
                c.createdAt = Instant.now().toString();
                list.add(0, c);
                store.saveFunctionalChanges(list);
                System.out.println("✓ 已添加功能级变更 " + c.id + "：" + c.title + "（共 " + list.size() + " 条）");
            } catch (Exception e) {
                System.err.println("添加失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "list", description = "列出功能级变更")
    static class ChangeListCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                List<FunctionalChange> list = svc.functionalChanges();
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(list));
                    return;
                }
                System.out.println("功能级变更（" + list.size() + "）");
                for (FunctionalChange c : list) {
                    System.out.println("  " + c.id + "  " + c.title);
                    if (c.intent != null && !c.intent.isBlank()) System.out.println("      intent: " + c.intent);
                    if (c.files != null && !c.files.isEmpty()) System.out.println("      files: " + String.join(", ", c.files));
                    if (c.commits != null && !c.commits.isEmpty()) System.out.println("      commits: " + String.join(", ", c.commits));
                }
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "cards", description = "文件卡（文件卡 + 函数子卡）", subcommands = {CardsListCmd.class, CardsShowCmd.class})
    static class CardsCmd implements Runnable {
        @CommandLine.Spec
        CommandLine.Model.CommandSpec spec;

        @Override
        public void run() {
            spec.commandLine().usage(System.out);
        }
    }

    @Command(name = "list", description = "列出文件卡")
    static class CardsListCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--limit", defaultValue = "50")
        int limit;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                List<Map<String, Object>> list = svc.cardsList();
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(list));
                    return;
                }
                System.out.println("文件卡（" + list.size() + "）");
                int n = 0;
                for (Map<String, Object> c : list) {
                    if (n++ >= limit) break;
                    System.out.println("  " + c.get("file") + "  [函数 " + c.get("functions") + " · 类 " + c.get("classes") + "]  " + cut(String.valueOf(c.get("purpose")), 60));
                }
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "show", description = "查看文件卡详情")
    static class CardsShowCmd implements Runnable {
        @Parameters(index = "0", description = "文件路径（相对项目根）")
        String file;
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--json")
        boolean json;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                Map<String, Object> c = svc.card(file);
                if (c == null) {
                    System.err.println("未找到文件卡: " + file);
                    System.exit(1);
                }
                if (json) {
                    System.out.println(AtlasStore.json().writeValueAsString(c));
                    return;
                }
                System.out.println("文件卡 " + c.get("file") + "  service=" + c.get("service"));
                System.out.println("  职责: " + safe(String.valueOf(c.get("purpose"))));
                System.out.println("  函数子卡: " + ((List<?>) c.get("functions")).size() + " · 入口: " + ((List<?>) c.get("endpoints")).size()
                        + " · 涉及表: " + ((List<?>) c.get("tables")).size());
                @SuppressWarnings("unchecked") List<Map<String, Object>> fns = (List<Map<String, Object>>) c.get("functions");
                for (Map<String, Object> fn : fns) {
                    System.out.println("  - " + fn.get("name") + "  " + fn.get("signature") + "  L" + fn.get("line")
                            + "  调用×" + fn.get("callCount") + " 被调用×" + fn.get("calledByCount"));
                }
                @SuppressWarnings("unchecked") List<CommitInfo> commits = (List<CommitInfo>) c.get("commits");
                System.out.println("  变更历史: " + commits.size() + " 个提交");
                for (int i = 0; i < Math.min(5, commits.size()); i++) {
                    CommitInfo ci = commits.get(i);
                    System.out.println("    " + shortHash(ci.hash) + "  " + ci.date + "  " + ci.subject);
                }
            } catch (Exception e) {
                System.err.println("查询失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    @Command(name = "export", description = "导出 Markdown 概览报告（默认 .atlas/reports/overview.md）")
    static class ExportCmd implements Runnable {
        @Option(names = {"--project", "-p"})
        Path project;
        @Option(names = "--out", description = "输出文件（默认 .atlas/reports/overview.md）")
        Path out;

        @Override
        public void run() {
            Path root = resolveProject(project);
            try {
                AtlasService svc = AtlasService.load(root);
                String md = svc.exportMarkdown();
                Path target;
                if (out != null) {
                    target = out.toAbsolutePath();
                    Files.writeString(target, md);
                } else {
                    new AtlasStore(root).writeReport(md);
                    target = root.resolve(".atlas/reports/overview.md");
                }
                System.out.println("✓ 已导出 " + target + "（" + md.length() + " 字符）");
            } catch (Exception e) {
                System.err.println("导出失败: " + e.getMessage());
                System.exit(1);
            }
        }
    }

    private static String shortHash(String h) {
        return h == null ? "-" : (h.length() > 7 ? h.substring(0, 7) : h);
    }

    private static String safe(String s) {
        return s == null ? "-" : s;
    }

    private static String cut(String s, int max) {
        if (s == null) return "-";
        return s.length() <= max ? s : s.substring(0, max - 1) + "…";
    }
}
