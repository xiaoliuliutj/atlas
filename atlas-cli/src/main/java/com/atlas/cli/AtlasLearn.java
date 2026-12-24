package com.atlas.cli;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.dataformat.yaml.YAMLMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

/**
 * learn：校验 .atlas/conventions.yaml，并给出每条约定在侦察结果（.atlas/recon.json）里认领的聚类规模，
 * 供分析者填 .atlas/expectations.yaml。预期命中数锚在聚类规模上，不凭空估。
 *
 * 校验规则和聚类匹配与 Go 适配器的约定层保持一致（conventions.mjs / adapters/conventions.mjs）；
 * 这里只给规模，不改任何文件。
 */
public class AtlasLearn {

    public static class ClusterRef {
        public String key;
        public int count;
    }

    public static class Claim {
        public String kind;
        public String id;
        public int callPoints;
        public String unit = "处调用点";
        public String note = "";
        public List<ClusterRef> clusters = new ArrayList<>();
    }

    public static class Result {
        public boolean conventionsFound;
        public boolean reconFound;
        public final List<String> problems = new ArrayList<>();
        public int clusters;
        public int callPoints;
        public final List<Claim> claims = new ArrayList<>();

        public boolean ok() {
            return conventionsFound && problems.isEmpty();
        }
    }

    private static final Set<String> LAYERS = Set.of("ENTRY", "APPLICATION", "DOMAIN", "INFRASTRUCTURE", "SUPPORT");
    private static final List<String> LIST_KEYS = List.of("layers", "symbolRules", "routes", "mounts", "dataAccess", "schedulers", "entries");
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final YAMLMapper YAML = new YAMLMapper();

    public Result run(Path projectRoot) throws IOException {
        Path root = projectRoot.toAbsolutePath().normalize();
        Path atlas = root.resolve(".atlas");
        Result r = new Result();

        JsonNode conv = null;
        Path convFile = atlas.resolve("conventions.yaml");
        if (Files.isRegularFile(convFile)) {
            r.conventionsFound = true;
            try {
                JsonNode node = YAML.readTree(convFile.toFile());
                if (node == null || !node.isObject()) r.problems.add("conventions.yaml 顶层必须是对象");
                else conv = node;
            } catch (Exception e) {
                r.problems.add("conventions.yaml 解析失败: " + e.getMessage());
            }
        }

        JsonNode clusters = null;
        Path reconFile = atlas.resolve("recon.json");
        if (Files.isRegularFile(reconFile)) {
            r.reconFound = true;
            clusters = JSON.readTree(reconFile.toFile()).path("clusters");
            for (JsonNode c : clusters) {
                r.clusters += 1;
                r.callPoints += c.path("count").asInt(0);
                if (!c.path("lines").isObject()) {
                    r.problems.add("recon.json 的聚类没有调用点明细（lines），重新运行 atlas recon");
                    clusters = null;
                    break;
                }
            }
        }

        if (conv != null) {
            validate(conv, r.problems);
            if (clusters != null) claim(conv, clusters, r.claims);
        }
        return r;
    }

    // ================= 约定校验 =================

    private static void validate(JsonNode c, List<String> problems) {
        for (String key : LIST_KEYS) {
            JsonNode v = c.get(key);
            if (v == null || v.isNull()) continue;
            if (!v.isArray()) {
                problems.add(key + " 必须是列表");
                continue;
            }
            int i = 0;
            for (JsonNode item : v) {
                i += 1;
                if (!item.isObject()) problems.add(key + " 第 " + i + " 项不是对象");
            }
        }
        for (JsonNode l : items(c, "layers")) {
            String path = text(l, "path");
            if (path.isEmpty()) problems.add("layers 缺少 path");
            else if (!LAYERS.contains(text(l, "layer"))) problems.add("layers " + path + " 的 layer 非法: " + text(l, "layer"));
        }
        for (JsonNode x : items(c, "routes")) {
            String id = text(x, "id");
            if (id.isEmpty()) problems.add("routes 缺少 id");
            JsonNode w = x.get("handlerWrapper");
            if (w != null && w.isObject() && text(w, "method").isEmpty()) {
                problems.add("routes " + id + " 的 handlerWrapper 缺少 method");
            }
        }
        for (JsonNode x : items(c, "mounts")) {
            if (text(x, "id").isEmpty() || text(x, "method").isEmpty()) {
                problems.add("mounts " + text(x, "id") + " 缺少 id 或 method");
            }
        }
        for (JsonNode x : items(c, "dataAccess")) {
            if (text(x, "id").isEmpty()) problems.add("dataAccess 缺少 id");
        }
        for (JsonNode x : items(c, "schedulers")) {
            if (text(x, "id").isEmpty() || text(x, "registrar").isEmpty()) {
                problems.add("schedulers " + text(x, "id") + " 缺少 id 或 registrar");
            }
        }
        for (JsonNode x : items(c, "entries")) {
            if (text(x, "handler").isEmpty()) problems.add("entries " + text(x, "name") + " 缺少 handler");
        }
        JsonNode messaging = c.get("messaging");
        if (messaging != null && messaging.isObject()) {
            for (JsonNode x : items(messaging, "producers")) {
                if (text(x, "id").isEmpty()) problems.add("messaging.producers 缺少 id");
            }
            for (JsonNode x : items(messaging, "consumers")) {
                if (text(x, "id").isEmpty() || text(x, "registrar").isEmpty()) {
                    problems.add("messaging.consumers " + text(x, "id") + " 缺少 id 或 registrar");
                }
            }
        }
    }

    // ================= 聚类认领 =================

    private static void claim(JsonNode c, JsonNode clusters, List<Claim> out) {
        for (JsonNode route : items(c, "routes")) {
            JsonNode w = route.get("handlerWrapper");
            if (w == null || !w.isObject()) continue;
            String method = text(w, "method");
            if (method.isEmpty()) continue;
            out.add(claim("handlerWrapper", method, clusters, k -> method.equals(field(k))));
        }
        for (JsonNode m : items(c, "mounts")) {
            String id = text(m, "id");
            String method = lastSegment(text(m, "method"));
            if (id.isEmpty() || method.isEmpty()) continue;
            // 挂载调用点：方法调用，且被调方法能解析到项目实体（与路由分析器同一口径）
            Claim mounts = claim("mounts", id, clusters, k -> "method".equals(k.path("kind").asText())
                    && method.equals(field(k)) && k.path("calleeResolved").asBoolean());
            mounts.unit = "处挂载调用点";
            mounts.note = "覆盖度按挂载到的路由行计，不能直接当 expectHits";
            out.add(mounts);
        }
        for (JsonNode d : items(c, "dataAccess")) {
            String id = text(d, "id");
            if (id.isEmpty()) continue;
            out.add(claim("dataAccess", id, clusters, k -> receiverMatches(k, d)));
        }
        JsonNode messaging = c.get("messaging");
        if (messaging != null && messaging.isObject()) {
            for (JsonNode p : items(messaging, "producers")) {
                String id = text(p, "id");
                if (id.isEmpty()) continue;
                out.add(claim("messaging.producers", id, clusters, k -> receiverMatches(k, p)));
            }
            for (JsonNode x : items(messaging, "consumers")) {
                String id = text(x, "id");
                String registrar = text(x, "registrar");
                if (id.isEmpty() || registrar.isEmpty()) continue;
                out.add(claim("messaging.consumers", id, clusters, k -> symbolMatches(registrar, symbolCandidates(k))));
            }
        }
        for (JsonNode s : items(c, "schedulers")) {
            String id = text(s, "id");
            String registrar = text(s, "registrar");
            if (id.isEmpty() || registrar.isEmpty()) continue;
            out.add(claim("schedulers", id, clusters, k -> symbolMatches(registrar, symbolCandidates(k))));
        }
    }

    /** 一条约定认领的聚类；合计是去重后的调用点数（同一行上的链步骤算一处） */
    private static Claim claim(String kind, String id, JsonNode clusters, Predicate<JsonNode> matcher) {
        Claim c = new Claim();
        c.kind = kind;
        c.id = id;
        Set<String> points = new LinkedHashSet<>();
        for (JsonNode k : clusters) {
            if (!matcher.test(k)) continue;
            ClusterRef ref = new ClusterRef();
            ref.key = k.path("key").asText("");
            ref.count = k.path("count").asInt(0);
            c.clusters.add(ref);
            Iterator<Map.Entry<String, JsonNode>> files = k.path("lines").fields();
            while (files.hasNext()) {
                Map.Entry<String, JsonNode> en = files.next();
                for (JsonNode line : en.getValue()) points.add(en.getKey() + ":" + line.asInt());
            }
        }
        c.callPoints = points.size();
        return c;
    }

    /** 接收者类型匹配：receiverTypes（类型模式）或 importPaths（import path 前缀） */
    private static boolean receiverMatches(JsonNode cluster, JsonNode convention) {
        JsonNode recv = cluster.path("receiver");
        String typeName = recv.path("typeName").asText("");
        String imp = recv.path("importSource").asText("");
        for (JsonNode p : convention.path("receiverTypes")) {
            if (typeMatches(typeName, imp, p.asText(""))) return true;
        }
        for (JsonNode p : convention.path("importPaths")) {
            String path = p.asText("");
            if (!path.isEmpty() && (imp.equals(path) || imp.startsWith(path + "/"))) return true;
        }
        return false;
    }

    /** 类型模式：Type、pkg.Type、*pkg.Type（指针无关）；pkg 是 import path 的最后一段、完整路径或以 / 结尾的后缀 */
    static boolean typeMatches(String typeName, String importSource, String pattern) {
        String p = pattern == null ? "" : pattern.replaceFirst("^[*&\\[\\]\\s]+", "").trim();
        if (p.isEmpty() || typeName == null || typeName.isEmpty()) return false;
        int dot = p.lastIndexOf('.');
        String pType = dot > 0 ? p.substring(dot + 1) : p;
        String pQual = dot > 0 ? p.substring(0, dot) : "";
        if (!pType.equals(typeName)) return false;
        if (pQual.isEmpty()) return true;
        if (importSource == null || importSource.isEmpty()) return false;
        String last = importSource.substring(importSource.lastIndexOf('/') + 1);
        return pQual.equals(importSource) || pQual.equals(last) || importSource.endsWith("/" + pQual);
    }

    /** 一个调用点可用的符号写法集合（与适配器一致：包级调用点的类型是被调函数的返回类型） */
    private static Set<String> symbolCandidates(JsonNode cluster) {
        Set<String> out = new LinkedHashSet<>();
        String field = field(cluster);
        out.add(field);
        JsonNode recv = cluster.path("receiver");
        String typeName = recv.path("typeName").asText("");
        String imp = recv.path("importSource").asText("");
        if (!typeName.isEmpty()) out.add(typeName + "." + field);
        if (!imp.isEmpty()) {
            out.add(imp + "." + field);
            if (!typeName.isEmpty()) out.add(imp + "." + typeName + "." + field);
        }
        return out;
    }

    /** 符号模式：精确、*suffix（后缀匹配） */
    static boolean symbolMatches(String pattern, Set<String> candidates) {
        String p = pattern == null ? "" : pattern.trim();
        if (p.isEmpty()) return false;
        if (candidates.contains(p)) return true;
        if (p.startsWith("*")) {
            String suffix = p.substring(1);
            for (String c : candidates) {
                if (c.endsWith(suffix)) return true;
            }
        }
        return false;
    }

    // ================= 输出 =================

    public String text(Result r) {
        StringBuilder sb = new StringBuilder();
        sb.append("约定校验  ");
        if (!r.conventionsFound) sb.append("没有 .atlas/conventions.yaml");
        else if (r.problems.isEmpty()) sb.append("通过");
        else sb.append("发现 ").append(r.problems.size()).append(" 个问题");
        sb.append("\n");
        for (String p : r.problems) sb.append("  问题  ").append(p).append("\n");
        if (!r.conventionsFound) return sb.toString();

        if (!r.reconFound) {
            sb.append("侦察      没有 .atlas/recon.json，先运行 atlas recon（聚类规模无法给出）\n");
            return sb.toString();
        }
        sb.append("侦察      聚类 ").append(r.clusters).append(" 个（调用点 ").append(r.callPoints).append(" 处）\n");
        sb.append("约定认领的聚类规模（预期命中数的依据；合计按调用点去重，同一行上的链步骤算一处）\n");
        for (Claim c : r.claims) {
            sb.append("  ").append(c.kind).append(":").append(c.id).append("  ").append(c.callPoints).append(" ").append(c.unit);
            if (!c.note.isEmpty()) sb.append("（").append(c.note).append("）");
            sb.append("\n");
            if (c.clusters.isEmpty()) {
                sb.append("    （侦察里没有匹配的聚类）\n");
                continue;
            }
            for (ClusterRef k : c.clusters) sb.append("    ").append(k.count).append("  ").append(k.key).append("\n");
        }
        return sb.toString();
    }

    public String json(Result r) throws IOException {
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("ok", r.ok());
        doc.put("conventionsFound", r.conventionsFound);
        doc.put("reconFound", r.reconFound);
        doc.put("problems", r.problems);
        doc.put("clusters", r.clusters);
        doc.put("callPoints", r.callPoints);
        doc.put("claims", r.claims);
        return JSON.writeValueAsString(doc);
    }

    // ================= 小工具 =================

    private static List<JsonNode> items(JsonNode parent, String key) {
        List<JsonNode> out = new ArrayList<>();
        JsonNode v = parent.get(key);
        if (v == null || !v.isArray()) return out;
        for (JsonNode item : v) {
            if (item.isObject()) out.add(item);
        }
        return out;
    }

    private static String text(JsonNode node, String key) {
        JsonNode v = node.get(key);
        return v == null || !v.isValueNode() ? "" : v.asText("").trim();
    }

    private static String field(JsonNode cluster) {
        return cluster.path("field").asText("");
    }

    private static String lastSegment(String symbol) {
        int i = symbol.lastIndexOf('.');
        return i >= 0 ? symbol.substring(i + 1) : symbol;
    }
}
