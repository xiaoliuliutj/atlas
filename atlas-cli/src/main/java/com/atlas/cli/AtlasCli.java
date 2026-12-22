package com.atlas.cli;

import com.atlas.contract.FlowDetailDto;
import com.atlas.contract.FlowSummaryDto;
import com.atlas.contract.NodeDetailDto;
import com.atlas.server.AtlasService;
import com.atlas.server.HttpApiServer;
import com.atlas.server.McpServer;
import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Flow;
import com.atlas.store.AtlasStore;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;
import picocli.CommandLine.Parameters;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;

@Command(
        name = "atlas",
        mixinStandardHelpOptions = true,
        version = "atlas 0.1.0 (demo)",
        description = "星图 Atlas - AI 外接上下文库（依附项目的即插即用 Java/Spring 分析器）",
        subcommands = {
                AtlasCli.InitCmd.class,
                AtlasCli.ScanCmd.class,
                AtlasCli.FlowsCmd.class,
                AtlasCli.NodeCmd.class,
                AtlasCli.ServeCmd.class,
                AtlasCli.McpCmd.class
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
                System.out.println("  输出: " + root.resolve(".atlas").resolve("model") + "/graph.json, flows.json");
            } catch (Exception e) {
                System.err.println("扫描失败: " + e.getMessage());
                e.printStackTrace(System.err);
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

    private static String safe(String s) {
        return s == null ? "-" : s;
    }

    private static String cut(String s, int max) {
        if (s == null) return "-";
        return s.length() <= max ? s : s.substring(0, max - 1) + "…";
    }
}
