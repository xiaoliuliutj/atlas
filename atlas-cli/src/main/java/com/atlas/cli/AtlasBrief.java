package com.atlas.cli;

import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.GraphModel;
import com.atlas.store.AtlasStore;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * brief：按 git 范围生成变更影响包——受影响的业务流、表、外部系统，每条带文件行号，
 * 写入 .atlas/ai/packs/impact.json，AI 据此写影响简报和风险假设。
 *
 * 受影响 = 节点的源码位置落在变更文件里；inHunk 表示该行本身在变更行范围内（改的是声明行还是函数体）。
 */
public class AtlasBrief {

    public static class FileChange {
        public String status;
        public String path;
        public String oldPath = "";
        /** 新侧的变更行范围 [起, 止]（闭区间） */
        public final List<int[]> hunks = new ArrayList<>();
    }

    public static class NodeImpact {
        public String id;
        /** entity | component */
        public String kind;
        public String name;
        public String file;
        public int line;
        public boolean inHunk;
    }

    public static class FlowImpact {
        public String id;
        public String name;
        public String kind;
        public String trigger;
        public final List<NodeImpact> nodes = new ArrayList<>();
    }

    public static class Site {
        public String file;
        public int line;
        public boolean inHunk;
    }

    public static class TableImpact {
        public String table;
        public final List<Site> sites = new ArrayList<>();
    }

    public static class ExternalImpact {
        public String id;
        public String name;
        public String target;
        public String file;
        public int line;
        public boolean inHunk;
    }

    public static class Result {
        public String range;
        public Path file;
        public final List<FileChange> files = new ArrayList<>();
        public final List<FlowImpact> flows = new ArrayList<>();
        public final List<TableImpact> tables = new ArrayList<>();
        public final List<ExternalImpact> externals = new ArrayList<>();
    }

    private static final String DB = "db";
    private static final String EXTERNAL_SERVICE = "external_service";
    private static final Pattern HUNK = Pattern.compile("^@@ -\\d+(?:,\\d+)? \\+(\\d+)(?:,(\\d+))? @@");

    public Result run(Path projectRoot, String range) throws IOException {
        if (range == null || range.isBlank()) {
            throw new IOException("缺少 git 范围（--diff <范围>，如 HEAD~1..HEAD）");
        }
        String rev = range.trim();
        if (rev.startsWith("-")) throw new IOException("git 范围不能以 - 开头: " + rev);

        Path root = projectRoot.toAbsolutePath().normalize();
        AtlasStore store = new AtlasStore(root);
        GraphModel graph = store.loadGraph();
        List<Flow> flows = store.loadFlows();

        Result r = new Result();
        r.range = rev;
        Map<String, FileChange> byPath = new LinkedHashMap<>();
        for (String line : git(root, "diff", "--name-status", "--no-ext-diff", "-M", "--relative", rev, "--").split("\n")) {
            if (line.isBlank()) continue;
            String[] parts = line.split("\t");
            if (parts.length < 2) continue;
            FileChange fc = new FileChange();
            fc.status = parts[0].isEmpty() ? "M" : parts[0].substring(0, 1);
            if (("R".equals(fc.status) || "C".equals(fc.status)) && parts.length >= 3) {
                fc.oldPath = unquote(parts[1]);
                fc.path = unquote(parts[2]);
            } else {
                fc.path = unquote(parts[1]);
            }
            byPath.put(fc.path, fc);
            r.files.add(fc);
        }
        // --no-prefix：路径不带 a/ b/（也不受 diff.mnemonicPrefix 影响）；文件头只在 hunk 之外识别，
        // 免得把内容以 "++ " 开头的新增行当成文件头
        String current = null;
        boolean inHunk = false;
        for (String line : git(root, "diff", "--no-ext-diff", "--no-prefix", "-U0", "-M", "--relative", rev, "--").split("\n")) {
            if (line.startsWith("diff --git ")) {
                inHunk = false;
                continue;
            }
            if (!inHunk && line.startsWith("+++ ")) {
                String p = unquote(line.substring(4).trim());
                current = "/dev/null".equals(p) ? null : p;
                continue;
            }
            Matcher m = HUNK.matcher(line);
            if (!m.find()) continue;
            inHunk = true;
            if (current == null) continue;
            FileChange fc = byPath.get(current);
            if (fc == null) continue;
            int start = Integer.parseInt(m.group(1));
            int count = m.group(2) == null ? 1 : Integer.parseInt(m.group(2));
            fc.hunks.add(new int[]{start, start + Math.max(count, 1) - 1});
        }

        Map<String, CodeEntity> entityById = new LinkedHashMap<>();
        for (CodeEntity e : graph.entities) if (e != null) entityById.put(e.id, e);
        Map<String, Component> componentById = new LinkedHashMap<>();
        for (Component c : graph.components) if (c != null) componentById.put(c.id, c);

        // 节点 id → 落在变更文件里的位置
        Map<String, List<Site>> hits = new LinkedHashMap<>();
        for (CodeEntity e : entityById.values()) {
            String file = AtlasStore.fileOfLocation(e.location);
            if (file != null && byPath.containsKey(file)) {
                hits.put(e.id, List.of(site(byPath.get(file), file, AtlasStore.lineOfLocation(e.location))));
            }
        }
        for (Component c : componentById.values()) {
            List<Site> sites = new ArrayList<>();
            for (Evidence ev : c.evidence == null ? List.<Evidence>of() : c.evidence) {
                if (ev == null || !byPath.containsKey(ev.file)) continue;
                addSite(sites, site(byPath.get(ev.file), ev.file, ev.line));
            }
            if (sites.isEmpty()) {
                String file = AtlasStore.fileOfLocation(c.location);
                if (file != null && byPath.containsKey(file)) {
                    sites.add(site(byPath.get(file), file, AtlasStore.lineOfLocation(c.location)));
                }
            }
            if (!sites.isEmpty()) hits.put(c.id, sites);
        }

        for (Flow f : flows) {
            if (f == null) continue;
            FlowImpact fi = new FlowImpact();
            fi.id = f.id;
            fi.name = f.name;
            fi.kind = f.kind;
            fi.trigger = f.trigger;
            Set<String> seen = new LinkedHashSet<>();
            for (String id : f.entryIds) addNode(fi, seen, id, entityById, componentById, hits);
            for (String id : f.businessNodes) addNode(fi, seen, id, entityById, componentById, hits);
            for (String id : f.collapsedComponents) addNode(fi, seen, id, entityById, componentById, hits);
            if (!fi.nodes.isEmpty()) r.flows.add(fi);
        }

        Map<String, TableImpact> tables = new TreeMap<>();
        for (Component c : componentById.values()) {
            if (!DB.equals(c.kind) || !hits.containsKey(c.id)) continue;
            Object t = c.attributes == null ? null : c.attributes.get("tables");
            if (!(t instanceof List<?> list)) continue;
            for (Object o : list) {
                String name = String.valueOf(o);
                if (name.isEmpty()) continue;
                TableImpact ti = tables.computeIfAbsent(name, k -> {
                    TableImpact x = new TableImpact();
                    x.table = k;
                    return x;
                });
                for (Site s : hits.get(c.id)) addSite(ti.sites, s);
            }
        }
        r.tables.addAll(tables.values());

        for (Component c : componentById.values()) {
            if (!EXTERNAL_SERVICE.equals(c.kind) || !hits.containsKey(c.id)) continue;
            Site s = hits.get(c.id).get(0);
            ExternalImpact x = new ExternalImpact();
            x.id = c.id;
            x.name = c.name;
            x.target = c.attributes == null ? null : String.valueOf(c.attributes.get("target"));
            x.file = s.file;
            x.line = s.line;
            x.inHunk = s.inHunk;
            r.externals.add(x);
        }

        Path file = store.atlasDir().resolve("ai").resolve("packs").resolve("impact.json");
        Files.createDirectories(file.getParent());
        AtlasStore.json().writeValue(file.toFile(), doc(r, graph.project));
        r.file = file;
        return r;
    }

    public String json(Result r) throws IOException {
        return AtlasStore.json().writeValueAsString(doc(r, null));
    }

    private static Map<String, Object> doc(Result r, String project) {
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("range", r.range);
        doc.put("generatedAt", Instant.now().toString());
        if (project != null) doc.put("project", project);
        doc.put("files", r.files);
        doc.put("flows", r.flows);
        doc.put("tables", r.tables);
        doc.put("externals", r.externals);
        return doc;
    }

    public String text(Result r) {
        StringBuilder sb = new StringBuilder();
        sb.append("变更影响包  ").append(r.range).append("  → ").append(r.file).append("\n");
        Map<String, Integer> byStatus = new LinkedHashMap<>();
        for (FileChange f : r.files) byStatus.merge(f.status, 1, Integer::sum);
        sb.append("  变更文件 ").append(r.files.size()).append(" 个");
        for (Map.Entry<String, Integer> en : byStatus.entrySet()) {
            sb.append("  ").append(en.getKey()).append(" ").append(en.getValue());
        }
        sb.append("\n");

        sb.append("  受影响业务流 ").append(r.flows.size()).append(" 条\n");
        for (FlowImpact f : r.flows) {
            sb.append("    ").append(f.id).append("  ").append(f.name).append("  [").append(f.kind).append("]\n");
            for (NodeImpact n : f.nodes) {
                sb.append("      ").append(n.file).append(":").append(n.line).append(n.inHunk ? "  *  " : "     ").append(n.name).append("\n");
            }
        }
        sb.append("  受影响表 ").append(r.tables.size()).append(" 张\n");
        for (TableImpact t : r.tables) {
            sb.append("    ").append(t.table).append("\n");
            for (Site s : t.sites) {
                sb.append("      ").append(s.file).append(":").append(s.line).append(s.inHunk ? "  *\n" : "\n");
            }
        }
        sb.append("  受影响外部系统 ").append(r.externals.size()).append(" 个\n");
        for (ExternalImpact x : r.externals) {
            sb.append("    ").append(x.name).append("  ").append(x.file).append(":").append(x.line).append(x.inHunk ? "  *\n" : "\n");
        }
        sb.append("  （表只统计访问调用点落在变更文件里的表，表模型文件的改动不在此列；* 表示该行本身在变更行范围内）\n");
        return sb.toString();
    }

    // ================= 内部 =================

    private static void addNode(FlowImpact fi, Set<String> seen, String id,
                                Map<String, CodeEntity> entityById, Map<String, Component> componentById,
                                Map<String, List<Site>> hits) {
        if (id == null || !hits.containsKey(id) || !seen.add(id)) return;
        Site s = hits.get(id).get(0);
        NodeImpact n = new NodeImpact();
        n.id = id;
        CodeEntity e = entityById.get(id);
        if (e != null) {
            n.kind = "entity";
            n.name = e.name;
        } else {
            Component c = componentById.get(id);
            n.kind = "component";
            n.name = c == null ? id : c.name;
        }
        n.file = s.file;
        n.line = s.line;
        n.inHunk = s.inHunk;
        fi.nodes.add(n);
    }

    private static Site site(FileChange fc, String file, int line) {
        Site s = new Site();
        s.file = file;
        s.line = line;
        s.inHunk = "D".equals(fc.status);
        for (int[] h : fc.hunks) {
            if (line >= h[0] && line <= h[1]) {
                s.inHunk = true;
                break;
            }
        }
        return s;
    }

    private static void addSite(List<Site> sites, Site s) {
        for (Site x : sites) {
            if (x.file.equals(s.file) && x.line == s.line) return;
        }
        sites.add(s);
    }

    private static String git(Path root, String... args) throws IOException {
        List<String> cmd = new ArrayList<>(List.of("git", "-C", root.toString(), "-c", "core.quotepath=false", "-c", "color.ui=false"));
        cmd.addAll(List.of(args));
        Process p;
        try {
            p = new ProcessBuilder(cmd).start();
        } catch (IOException e) {
            throw new IOException("无法运行 git: " + e.getMessage());
        }
        String out;
        String err;
        try (var in = p.getInputStream(); var er = p.getErrorStream()) {
            out = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            err = new String(er.readAllBytes(), StandardCharsets.UTF_8);
        }
        int code;
        try {
            code = p.waitFor();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("git 被中断", e);
        }
        if (code != 0) {
            String msg = (err.isBlank() ? out : err).strip();
            int nl = msg.indexOf('\n');
            throw new IOException("git " + String.join(" ", args) + " 失败（退出码 " + code + "）：" + (nl < 0 ? msg : msg.substring(0, nl)));
        }
        return out;
    }

    /** git 对含引号 / 反斜杠 / 制表符的路径加引号并转义 */
    private static String unquote(String p) {
        String s = p.trim();
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            return s.substring(1, s.length() - 1).replace("\\t", "\t").replace("\\\"", "\"").replace("\\\\", "\\");
        }
        return s;
    }
}
