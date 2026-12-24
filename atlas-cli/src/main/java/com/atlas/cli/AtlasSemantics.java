package com.atlas.cli;

import com.atlas.spi.model.AiAnnotations;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.GraphModel;
import com.atlas.store.AtlasStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * 语义标注的证据链（atlas annotate --emit / --apply）。
 *
 * emit：生成证据包到 .atlas/ai/packs/——业务流、表模型、外部依赖，每条带证据和证据哈希。
 * apply：读 .atlas/ai/semantics.json，校验证据引用（节点 id、实体 id、文件行号必须存在）和证据哈希后，
 *        写入 .atlas/ai/annotations.json；哈希变了的标为过期。
 *
 * 证据哈希 = 这条标注引用的全部证据的规范化文本（节点 id、位置、名称、签名、所在源码行）
 * 去重、按字典序拼接后的 sha256。哈希变了说明 AI 读过的证据变了。
 */
public class AtlasSemantics {

    public static class EmitResult {
        public Path dir;
        public int flows;
        public int objects;
        public int externals;
    }

    public static class ApplyResult {
        public Path file;
        public int applied;
        public int stale;
        public int rejected;
        public final List<String> rejections = new ArrayList<>();
    }

    public static class Stale {
        public int total;
        /** {kind, target, name} */
        public final List<Map<String, Object>> items = new ArrayList<>();
    }

    private static final String TABLE_MODEL = "table_model";
    private static final String EXTERNAL_SERVICE = "external_service";
    private static final Set<String> TYPE_KINDS = Set.of("struct", "class", "interface", "type", "enum", "record");
    private static final ObjectMapper JSON = new ObjectMapper();

    // ================= emit =================

    public EmitResult emit(Path projectRoot) throws IOException {
        Path root = projectRoot.toAbsolutePath().normalize();
        AtlasStore store = new AtlasStore(root);
        Model m = new Model(root, store.loadGraph(), store.loadFlows());
        Path dir = store.atlasDir().resolve("ai").resolve("packs");
        Files.createDirectories(dir);
        String generatedAt = Instant.now().toString();

        List<Map<String, Object>> flowEntries = new ArrayList<>();
        for (Flow f : m.flows) flowEntries.add(flowEntry(f, m));
        List<Map<String, Object>> objectEntries = new ArrayList<>();
        for (CodeEntity e : m.graph.entities) {
            if (TABLE_MODEL.equals(e.role)) objectEntries.add(objectEntry(e, m));
        }
        List<Map<String, Object>> externalEntries = new ArrayList<>();
        for (Component c : m.graph.components) {
            if (EXTERNAL_SERVICE.equals(c.kind)) externalEntries.add(externalEntry(c, m));
        }

        writePack(dir, "flows.json", "flow", m.graph.project, generatedAt, flowEntries);
        writePack(dir, "entities.json", "object", m.graph.project, generatedAt, objectEntries);
        writePack(dir, "externals.json", "external", m.graph.project, generatedAt, externalEntries);

        Map<String, Object> index = new LinkedHashMap<>();
        index.put("project", m.graph.project);
        index.put("generatedAt", generatedAt);
        index.put("evidenceHash", "sha256(证据引用的规范化文本去重排序后拼接)；证据和哈希原样抄进 semantics.json");
        index.put("semantics", "semantics.json");
        index.put("packs", List.of(
                packInfo("flow", "flows.json", flowEntries.size()),
                packInfo("object", "entities.json", objectEntries.size()),
                packInfo("external", "externals.json", externalEntries.size())));
        AtlasStore.json().writeValue(dir.resolve("index.json").toFile(), index);

        EmitResult r = new EmitResult();
        r.dir = dir;
        r.flows = flowEntries.size();
        r.objects = objectEntries.size();
        r.externals = externalEntries.size();
        return r;
    }

    private static Map<String, Object> flowEntry(Flow f, Model m) {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("id", f.id);
        e.put("name", f.name);
        e.put("kind", f.kind);
        e.put("trigger", f.trigger);
        e.put("domain", f.domain);
        e.put("service", f.service);
        e.put("readWrite", f.readWrite);

        List<Map<String, Object>> entries = new ArrayList<>();
        List<Map<String, Object>> nodes = new ArrayList<>();
        List<Map<String, Object>> components = new ArrayList<>();

        for (String id : f.entryIds) {
            Component c = m.components.get(id);
            if (c == null) continue;
            Map<String, Object> x = new LinkedHashMap<>();
            x.put("id", c.id);
            x.put("kind", c.kind);
            x.put("name", c.name);
            x.put("handlerEntityId", c.attributes == null ? null : c.attributes.get("handlerEntityId"));
            entries.add(x);
        }
        for (String id : f.businessNodes) {
            CodeEntity en = m.entities.get(id);
            if (en == null) continue;
            Map<String, Object> x = new LinkedHashMap<>();
            x.put("id", en.id);
            x.put("name", en.name);
            x.put("layer", en.layer == null ? null : en.layer.name());
            x.put("location", en.location);
            if (en.doc != null && !en.doc.isBlank()) x.put("doc", en.doc);
            nodes.add(x);
        }
        for (String id : f.collapsedComponents) {
            Component c = m.components.get(id);
            if (c == null) continue;
            components.add(componentView(c));
        }

        List<AiAnnotations.SemanticEvidence> evidence = flowEvidence(f, m);
        e.put("entry", entries);
        e.put("nodes", nodes);
        e.put("components", components);
        e.put("evidence", evidence);
        e.put("evidenceHash", evidenceHash(evidence, m));
        return e;
    }

    /** 业务流的默认证据：入口组件、业务节点、折叠组件（模型里存在的，按 id 去重） */
    private static List<AiAnnotations.SemanticEvidence> flowEvidence(Flow f, Model m) {
        List<AiAnnotations.SemanticEvidence> evidence = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (String id : f.entryIds) {
            if (m.components.containsKey(id)) addNode(evidence, seen, id);
        }
        for (String id : f.businessNodes) {
            if (m.entities.containsKey(id)) addNode(evidence, seen, id);
        }
        for (String id : f.collapsedComponents) {
            if (m.components.containsKey(id)) addNode(evidence, seen, id);
        }
        return evidence;
    }

    /** 表模型：TableName 方法（role=table_model）和它所属的类型定义 */
    private static Map<String, Object> objectEntry(CodeEntity tm, Model m) {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("id", tm.id);
        e.put("name", tm.qualifiedName);
        e.put("location", tm.location);
        if (tm.doc != null && !tm.doc.isBlank()) e.put("doc", tm.doc);

        CodeEntity type = m.typeOf(tm);
        if (type != null) {
            Map<String, Object> model = new LinkedHashMap<>();
            model.put("id", type.id);
            model.put("name", type.name);
            model.put("location", type.location);
            if (type.doc != null && !type.doc.isBlank()) model.put("doc", type.doc);
            e.put("model", model);
        }
        List<AiAnnotations.SemanticEvidence> evidence = objectEvidence(tm, m);
        e.put("evidence", evidence);
        e.put("evidenceHash", evidenceHash(evidence, m));
        return e;
    }

    /** 表模型的默认证据：TableName 方法和它所属的类型定义 */
    private static List<AiAnnotations.SemanticEvidence> objectEvidence(CodeEntity tm, Model m) {
        List<AiAnnotations.SemanticEvidence> evidence = new ArrayList<>();
        evidence.add(entityRef(tm.id));
        CodeEntity type = m.typeOf(tm);
        if (type != null) evidence.add(entityRef(type.id));
        return evidence;
    }

    private static Map<String, Object> externalEntry(Component c, Model m) {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("id", c.id);
        e.put("name", c.name);
        Map<String, Object> attrs = c.attributes == null ? Map.of() : c.attributes;
        for (String key : List.of("target", "protocol", "host")) {
            if (attrs.containsKey(key)) e.put(key, attrs.get(key));
        }
        e.put("location", c.location);
        List<Map<String, Object>> callers = new ArrayList<>();
        for (String ref : c.implRefs == null ? List.<String>of() : c.implRefs) {
            CodeEntity en = m.entities.get(ref);
            if (en == null) continue;
            Map<String, Object> x = new LinkedHashMap<>();
            x.put("id", en.id);
            x.put("name", en.name);
            x.put("location", en.location);
            callers.add(x);
        }
        e.put("callers", callers);

        List<AiAnnotations.SemanticEvidence> evidence = externalEvidence(c);
        e.put("evidence", evidence);
        e.put("evidenceHash", evidenceHash(evidence, m));
        return e;
    }

    /** 外部依赖的默认证据：组件本身 */
    private static List<AiAnnotations.SemanticEvidence> externalEvidence(Component c) {
        List<AiAnnotations.SemanticEvidence> evidence = new ArrayList<>();
        evidence.add(nodeRef(c.id));
        return evidence;
    }

    private static Map<String, Object> componentView(Component c) {
        Map<String, Object> x = new LinkedHashMap<>();
        x.put("id", c.id);
        x.put("kind", c.kind);
        x.put("name", c.name);
        Map<String, Object> attrs = c.attributes == null ? Map.of() : c.attributes;
        for (String key : List.of("tables", "target", "topic", "operation")) {
            if (attrs.containsKey(key)) x.put(key, attrs.get(key));
        }
        x.put("location", c.location);
        return x;
    }

    private static void writePack(Path dir, String file, String kind, String project, String generatedAt,
                                  List<Map<String, Object>> entries) throws IOException {
        Map<String, Object> doc = new LinkedHashMap<>();
        doc.put("kind", kind);
        doc.put("project", project);
        doc.put("generatedAt", generatedAt);
        doc.put("entries", entries);
        AtlasStore.json().writeValue(dir.resolve(file).toFile(), doc);
    }

    private static Map<String, Object> packInfo(String kind, String file, int entries) {
        Map<String, Object> x = new LinkedHashMap<>();
        x.put("kind", kind);
        x.put("file", file);
        x.put("entries", entries);
        return x;
    }

    // ================= apply =================

    public ApplyResult apply(Path projectRoot) throws IOException {
        Path root = projectRoot.toAbsolutePath().normalize();
        AtlasStore store = new AtlasStore(root);
        Model m = new Model(root, store.loadGraph(), store.loadFlows());
        Path src = store.atlasDir().resolve("ai").resolve("semantics.json");
        if (!Files.isRegularFile(src)) throw new IOException("没有 .atlas/ai/semantics.json");
        JsonNode doc = JSON.readTree(src.toFile());
        JsonNode items = doc == null ? null : doc.path("semantics");
        if (items == null || !items.isArray()) throw new IOException(".atlas/ai/semantics.json 缺少 semantics 数组");

        AiAnnotations ann = store.readAiAnnotations();
        if (ann == null) {
            if (Files.exists(store.aiAnnotationsPath())) {
                throw new IOException(".atlas/ai/annotations.json 存在但读不出来，没有覆盖它");
            }
            ann = new AiAnnotations();
        }
        if (ann.semantics == null) ann.semantics = new ArrayList<>();

        ApplyResult r = new ApplyResult();
        r.file = store.aiAnnotationsPath();
        for (JsonNode item : items) {
            AiAnnotations.Semantic s;
            try {
                s = JSON.treeToValue(item, AiAnnotations.Semantic.class);
            } catch (Exception e) {
                r.rejected += 1;
                r.rejections.add("无法解析的条目: " + e.getMessage());
                continue;
            }
            String label = nz(s.kind) + " " + nz(s.target);
            String problem = validate(s, m);
            if (problem != null) {
                r.rejected += 1;
                r.rejections.add(label + ": " + problem);
                continue;
            }
            s.stale = isStale(s, m);
            if (s.stale) r.stale += 1;
            ann.semantics.removeIf(x -> nz(x.kind).equals(nz(s.kind)) && nz(x.target).equals(nz(s.target)));
            ann.semantics.add(s);
            r.applied += 1;
        }
        store.writeAiAnnotations(ann);
        return r;
    }

    /** 返回 null 表示通过，否则返回不能入库的原因 */
    private static String validate(AiAnnotations.Semantic s, Model m) {
        if (s == null) return "条目为空";
        String kind = nz(s.kind).trim();
        String target = nz(s.target).trim();
        if (target.isEmpty()) return "缺少 target";
        switch (kind) {
            case "flow" -> {
                if (!m.flowById.containsKey(target)) return "流不存在";
            }
            case "object" -> {
                CodeEntity e = m.entities.get(target);
                if (e == null) return "实体不存在";
                if (!TABLE_MODEL.equals(e.role)) return "实体不是表模型";
            }
            case "external" -> {
                Component c = m.components.get(target);
                if (c == null) return "组件不存在";
                if (!EXTERNAL_SERVICE.equals(c.kind)) return "组件不是外部依赖";
            }
            default -> {
                return "未知 kind: " + nz(s.kind);
            }
        }
        if (isBlank(s.name) && isBlank(s.summary) && isBlank(s.domain)) return "没有语义内容（name / summary / domain 都为空）";
        if (s.evidence == null || s.evidence.isEmpty()) return "没有证据";
        if (isBlank(s.evidenceHash)) return "缺少 evidenceHash";
        for (AiAnnotations.SemanticEvidence ref : s.evidence) {
            String problem = refProblem(ref, m);
            if (problem != null) return "证据 " + problem;
        }
        return null;
    }

    // ================= 证据哈希 =================

    /**
     * 过期判定：目标还在模型里；标注引用的证据哈希与当前代码一致；证据集合与目标现在的默认证据一致。
     * 目标没了、证据变了、目标多出或少了节点，都算过期。
     */
    private static boolean isStale(AiAnnotations.Semantic s, Model m) {
        List<AiAnnotations.SemanticEvidence> current = defaultEvidence(s, m);
        if (current == null) return true;
        String hash = evidenceHash(s.evidence, m);
        return hash == null || !hash.equals(s.evidenceHash) || !evidenceHash(current, m).equals(s.evidenceHash);
    }

    /** 标注目标现在的默认证据（与 emit 写进证据包的一致）；目标不存在返回 null */
    private static List<AiAnnotations.SemanticEvidence> defaultEvidence(AiAnnotations.Semantic s, Model m) {
        String kind = nz(s.kind).trim();
        String target = nz(s.target).trim();
        switch (kind) {
            case "flow": {
                Flow f = m.flowById.get(target);
                return f == null ? null : flowEvidence(f, m);
            }
            case "object": {
                CodeEntity e = m.entities.get(target);
                return e == null || !TABLE_MODEL.equals(e.role) ? null : objectEvidence(e, m);
            }
            case "external": {
                Component c = m.components.get(target);
                return c == null || !EXTERNAL_SERVICE.equals(c.kind) ? null : externalEvidence(c);
            }
            default:
                return null;
        }
    }

    /** 证据引用不存在时的原因；存在返回 null */
    private static String refProblem(AiAnnotations.SemanticEvidence ref, Model m) {
        if (ref == null) return "为空";
        String kind = nz(ref.kind).trim();
        switch (kind) {
            case "node":
                return m.entities.containsKey(ref.id) || m.components.containsKey(ref.id) ? null : "节点 " + ref.id + " 不存在";
            case "entity":
                if (m.entities.containsKey(ref.id)) return null;
                return m.components.containsKey(ref.id) ? "实体 id " + ref.id + " 指向了组件" : "实体 " + ref.id + " 不存在";
            case "file":
                return m.hasFileLine(ref.file, ref.line) ? null : "文件行 " + nz(ref.file) + ":" + ref.line + " 不存在";
            default:
                return "未知类型 " + nz(ref.kind);
        }
    }

    /** 证据哈希：全部证据的规范化文本去重、排序后拼接的 sha256；没有证据或任一引用无效返回 null */
    static String evidenceHash(List<AiAnnotations.SemanticEvidence> evidence, Model m) {
        if (evidence == null || evidence.isEmpty()) return null;
        Set<String> parts = new TreeSet<>();
        for (AiAnnotations.SemanticEvidence ref : evidence) {
            if (refProblem(ref, m) != null) return null;
            parts.add(canonical(ref, m));
        }
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(String.join("\n", parts).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }

    private static String canonical(AiAnnotations.SemanticEvidence ref, Model m) {
        String kind = nz(ref.kind).trim();
        if ("file".equals(kind)) {
            return String.join("|", "F", nz(ref.file), String.valueOf(ref.line), m.sourceLine(ref.file, ref.line));
        }
        CodeEntity e = m.entities.get(ref.id);
        if (e != null) {
            return String.join("|", "N", nz(e.id), nz(e.location), nz(e.kind), nz(e.name), nz(e.qualifiedName),
                    nz(e.returnType), String.valueOf(e.arity), nz(e.doc), m.sourceLineAt(e.location));
        }
        Component c = m.components.get(ref.id);
        return String.join("|", "N", nz(c.id), nz(c.location), nz(c.kind), nz(c.name), "", "", "", "",
                m.sourceLineAt(c.location));
    }

    /** 按当前代码重算每条语义标注的证据哈希，返回过期的；没有模型或没有标注时返回空 */
    public static Stale stale(Path projectRoot) {
        Stale out = new Stale();
        Path root = projectRoot.toAbsolutePath().normalize();
        AtlasStore store = new AtlasStore(root);
        AiAnnotations ann = store.readAiAnnotations();
        if (ann == null || ann.semantics == null || ann.semantics.isEmpty()) return out;
        out.total = ann.semantics.size();
        Model m;
        try {
            m = new Model(root, store.loadGraph(), store.loadFlows());
        } catch (IOException e) {
            return out;
        }
        for (AiAnnotations.Semantic s : ann.semantics) {
            if (s == null || !isStale(s, m)) continue;
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("kind", s.kind);
            row.put("target", s.target);
            row.put("name", s.name);
            out.items.add(row);
        }
        return out;
    }

    // ================= 模型视图 =================

    /** 按 id 找实体、组件、流，按需读项目内的源码行 */
    private static class Model {
        final Path root;
        final GraphModel graph;
        final List<Flow> flows;
        final Map<String, CodeEntity> entities = new LinkedHashMap<>();
        final Map<String, Component> components = new LinkedHashMap<>();
        final Map<String, Flow> flowById = new LinkedHashMap<>();
        private final Map<String, List<String>> lineCache = new LinkedHashMap<>();
        private Map<String, CodeEntity> typesByQualifiedName;

        Model(Path root, GraphModel graph, List<Flow> flows) {
            this.root = root;
            this.graph = graph;
            this.flows = flows == null ? List.of() : flows;
            if (graph.entities != null) for (CodeEntity e : graph.entities) if (e != null) entities.put(e.id, e);
            if (graph.components != null) for (Component c : graph.components) if (c != null) components.put(c.id, c);
            for (Flow f : this.flows) if (f != null) flowById.put(f.id, f);
        }

        /** 表模型方法所属的类型定义：限定名去掉最后一段（dao.Order.TableName → dao.Order） */
        CodeEntity typeOf(CodeEntity tableModel) {
            if (typesByQualifiedName == null) {
                typesByQualifiedName = new LinkedHashMap<>();
                for (CodeEntity e : entities.values()) {
                    if (e.qualifiedName != null && TYPE_KINDS.contains(e.kind)) typesByQualifiedName.putIfAbsent(e.qualifiedName, e);
                }
            }
            String qn = tableModel.qualifiedName;
            if (qn == null) return null;
            int dot = qn.lastIndexOf('.');
            return dot > 0 ? typesByQualifiedName.get(qn.substring(0, dot)) : null;
        }

        boolean hasFileLine(String file, int line) {
            return line >= 1 && line <= lines(file).size();
        }

        String sourceLineAt(String location) {
            return sourceLine(AtlasStore.fileOfLocation(location), AtlasStore.lineOfLocation(location));
        }

        String sourceLine(String file, int line) {
            List<String> all = lines(file);
            return line >= 1 && line <= all.size() ? all.get(line - 1).stripTrailing() : "";
        }

        /** 项目内的文件行；项目外、读不到的都当作没有 */
        private List<String> lines(String file) {
            if (file == null || file.isEmpty()) return List.of();
            return lineCache.computeIfAbsent(file, f -> {
                Path p = root.resolve(f).normalize();
                if (!p.startsWith(root) || !Files.isRegularFile(p)) return List.of();
                try {
                    // 非 UTF-8 源码按替换字符解码：读得出行，证据哈希才盖得住这一行
                    String text = new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
                    if (text.isEmpty()) return List.of();
                    if (text.endsWith("\n")) text = text.substring(0, text.length() - 1);
                    return List.of(text.split("\n", -1));
                } catch (IOException e) {
                    return List.of();
                }
            });
        }
    }

    // ================= 小工具 =================

    private static void addNode(List<AiAnnotations.SemanticEvidence> evidence, Set<String> seen, String id) {
        if (id == null || !seen.add(id)) return;
        evidence.add(nodeRef(id));
    }

    private static AiAnnotations.SemanticEvidence nodeRef(String id) {
        AiAnnotations.SemanticEvidence ref = new AiAnnotations.SemanticEvidence();
        ref.kind = "node";
        ref.id = id;
        return ref;
    }

    private static AiAnnotations.SemanticEvidence entityRef(String id) {
        AiAnnotations.SemanticEvidence ref = new AiAnnotations.SemanticEvidence();
        ref.kind = "entity";
        ref.id = id;
        return ref;
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}
