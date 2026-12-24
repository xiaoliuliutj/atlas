package com.atlas.store;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.config.Overrides;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.CommitInfo;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.FunctionalChange;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.RawEdge;
import com.atlas.spi.model.Resource;
import com.atlas.spi.model.VirtualRef;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.dataformat.yaml.YAMLGenerator;
import com.fasterxml.jackson.dataformat.yaml.YAMLMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * .atlas 目录读写：config.yaml / overrides.yaml（YAML），facts/*.jsonl 与 model/*.json（JSON）。
 */
public class AtlasStore {
    private final Path root;
    private final Path atlasDir;
    private static final ObjectMapper JSON = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);
    private static final ObjectMapper JSONL = new ObjectMapper();
    private static final YAMLMapper YAML = YAMLMapper.builder()
            .disable(YAMLGenerator.Feature.WRITE_DOC_START_MARKER)
            .build();

    public AtlasStore(Path projectRoot) {
        this.root = projectRoot.toAbsolutePath().normalize();
        this.atlasDir = root.resolve(".atlas");
    }

    public Path root() {
        return root;
    }

    public Path atlasDir() {
        return atlasDir;
    }

    public AtlasConfig readConfig() {
        Path p = atlasDir.resolve("config.yaml");
        if (!Files.exists(p)) return AtlasConfig.defaults();
        try {
            AtlasConfig cfg = YAML.readValue(p.toFile(), AtlasConfig.class);
            return cfg == null ? AtlasConfig.defaults() : cfg;
        } catch (Exception e) {
            return AtlasConfig.defaults();
        }
    }

    public Overrides readOverrides() {
        Path p = atlasDir.resolve("overrides.yaml");
        if (!Files.exists(p)) return new Overrides();
        try {
            Overrides ov = YAML.readValue(p.toFile(), Overrides.class);
            return ov == null ? new Overrides() : ov;
        } catch (Exception e) {
            return new Overrides();
        }
    }

    public void init() throws IOException {
        Files.createDirectories(atlasDir.resolve("facts"));
        Files.createDirectories(atlasDir.resolve("model"));
        Path cfg = atlasDir.resolve("config.yaml");
        if (!Files.exists(cfg)) {
            YAML.writeValue(cfg.toFile(), AtlasConfig.defaults());
        }
        Path ov = atlasDir.resolve("overrides.yaml");
        if (!Files.exists(ov)) {
            YAML.writeValue(ov.toFile(), new Overrides());
        }
        Path gi = atlasDir.resolve(".gitignore");
        if (!Files.exists(gi)) {
            Files.writeString(gi, "facts/\nmodel/\nreports/\n", StandardCharsets.UTF_8);
        }
    }

    public void writeAll(GraphModel graph, List<Flow> flows, FactBatch facts) throws IOException {
        Files.createDirectories(atlasDir.resolve("facts"));
        Files.createDirectories(atlasDir.resolve("model"));

        writeJsonl(atlasDir.resolve("facts/entities.jsonl"), graph.entities);
        writeJsonl(atlasDir.resolve("facts/edges.jsonl"), graph.edges);
        writeJsonl(atlasDir.resolve("facts/components.jsonl"), graph.components);
        writeJsonl(atlasDir.resolve("facts/resources.jsonl"), graph.resources);
        if (facts != null) {
            writeJsonl(atlasDir.resolve("facts/calls.jsonl"), facts.calls);
            writeJsonl(atlasDir.resolve("facts/files.jsonl"), facts.files);
        }

        JSON.writeValue(atlasDir.resolve("model/graph.json").toFile(), graph);
        JSON.writeValue(atlasDir.resolve("model/flows.json").toFile(), flows);

        Map<String, Object> index = new LinkedHashMap<>();
        index.put("version", "0");
        index.put("project", graph.project);
        index.put("generatedAt", graph.generatedAt);
        index.put("entities", graph.entities.size());
        index.put("flows", flows.size());
        index.put("components", graph.components.size());
        index.put("resources", graph.resources.size());
        index.put("stats", graph.stats);
        JSON.writeValue(atlasDir.resolve("model/index.json").toFile(), index);
    }

    /** 写入未解决项队列（外部适配器 unresolved 行）；传 null 或空列表时写空文件 */
    public void writeUnresolved(List<Map<String, Object>> items) throws IOException {
        Files.createDirectories(atlasDir.resolve("facts"));
        writeJsonl(atlasDir.resolve("facts/unresolved.jsonl"), items == null ? List.of() : items);
    }

    /** 写入约定覆盖度（外部适配器 coverage 行）；没有约定时写空对象 */
    public void writeCoverage(Map<String, Object> coverage) throws IOException {
        Files.createDirectories(atlasDir.resolve("model"));
        JSON.writeValue(atlasDir.resolve("model/coverage.json").toFile(), coverage == null ? Map.of() : coverage);
    }

    private void writeJsonl(Path p, List<?> items) throws IOException {
        StringBuilder sb = new StringBuilder();
        if (items != null) {
            for (Object o : items) {
                sb.append(JSONL.writeValueAsString(o)).append('\n');
            }
        }
        Files.writeString(p, sb.toString(), StandardCharsets.UTF_8);
    }

    // ================= 实现级变更（Git） =================

    public void writeCommits(List<CommitInfo> commits) throws IOException {
        Files.createDirectories(atlasDir.resolve("facts"));
        writeJsonl(atlasDir.resolve("facts/commits.jsonl"), commits);
    }

    public List<CommitInfo> loadCommits() {
        return readJsonl(atlasDir.resolve("facts/commits.jsonl"), CommitInfo.class);
    }

    private <T> List<T> readJsonl(Path p, Class<T> cls) {
        List<T> out = new ArrayList<>();
        if (!Files.exists(p)) return out;
        try {
            for (String line : Files.readAllLines(p, StandardCharsets.UTF_8)) {
                if (line.isBlank()) continue;
                out.add(JSONL.readValue(line, cls));
            }
        } catch (Exception e) {
            return new ArrayList<>();
        }
        return out;
    }

    // ================= 功能级变更（cards/changes.yml，真相源，可提交） =================

    public static class ChangesFile {
        public List<FunctionalChange> changes = new ArrayList<>();
    }

    public List<FunctionalChange> loadFunctionalChanges() {
        Path p = atlasDir.resolve("cards/changes.yml");
        if (!Files.exists(p)) return new ArrayList<>();
        try {
            ChangesFile f = YAML.readValue(p.toFile(), ChangesFile.class);
            return f == null || f.changes == null ? new ArrayList<>() : f.changes;
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    public void saveFunctionalChanges(List<FunctionalChange> changes) throws IOException {
        Files.createDirectories(atlasDir.resolve("cards"));
        ChangesFile f = new ChangesFile();
        f.changes = changes == null ? new ArrayList<>() : changes;
        YAML.writeValue(atlasDir.resolve("cards/changes.yml").toFile(), f);
    }

    // ================= 虚索引（virtual_refs.yml，真相源，可提交） =================

    public static class RefsFile {
        public List<VirtualRef> refs = new ArrayList<>();
    }

    public List<VirtualRef> loadVirtualRefs() {
        Path p = atlasDir.resolve("virtual_refs.yml");
        if (!Files.exists(p)) return new ArrayList<>();
        try {
            RefsFile f = YAML.readValue(p.toFile(), RefsFile.class);
            return f == null || f.refs == null ? new ArrayList<>() : f.refs;
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    public void saveVirtualRefs(List<VirtualRef> refs) throws IOException {
        RefsFile f = new RefsFile();
        f.refs = refs == null ? new ArrayList<>() : refs;
        YAML.writeValue(atlasDir.resolve("virtual_refs.yml").toFile(), f);
    }

    // ================= 文件卡草稿（cards/files/*.yaml，可人工编辑） =================

    /** 位置 "path:line" → 文件路径。 */
    public static String fileOfLocation(String location) {
        if (location == null || location.isBlank()) return null;
        int i = location.lastIndexOf(':');
        if (i > 0 && i < location.length() - 1) {
            String tail = location.substring(i + 1);
            boolean digits = !tail.isEmpty();
            for (int k = 0; k < tail.length(); k++) {
                if (!Character.isDigit(tail.charAt(k))) { digits = false; break; }
            }
            if (digits) return location.substring(0, i).replace('\\', '/');
        }
        return location.replace('\\', '/');
    }

    public static int lineOfLocation(String location) {
        if (location == null) return 0;
        int i = location.lastIndexOf(':');
        if (i > 0 && i < location.length() - 1) {
            try { return Integer.parseInt(location.substring(i + 1)); } catch (Exception ignored) { }
        }
        return 0;
    }

    public static boolean isFunctionKind(String kind) {
        return "method".equals(kind) || "constructor".equals(kind) || "function".equals(kind);
    }

    /**
     * 生成文件卡草稿：每个有实体的文件一份 YAML（默认已存在则跳过，可人工编辑）。
     *
     * @return 本次写入的卡片数
     */
    public int writeFileCards(GraphModel graph, boolean force) throws IOException {
        Path dir = atlasDir.resolve("cards/files");
        Files.createDirectories(dir);
        Map<String, List<CodeEntity>> byFile = new LinkedHashMap<>();
        for (CodeEntity e : graph.entities) {
            String f = fileOfLocation(e.location);
            if (f == null) continue;
            byFile.computeIfAbsent(f, k -> new ArrayList<>()).add(e);
        }
        int written = 0;
        for (Map.Entry<String, List<CodeEntity>> en : byFile.entrySet()) {
            String file = en.getKey();
            List<CodeEntity> ents = en.getValue();
            List<CodeEntity> functions = new ArrayList<>();
            List<CodeEntity> types = new ArrayList<>();
            for (CodeEntity e : ents) (isFunctionKind(e.kind) ? functions : types).add(e);
            if (functions.isEmpty() && types.isEmpty()) continue;
            Path target = dir.resolve(cardFileName(file));
            if (!force && Files.exists(target)) continue;
            Map<String, Object> card = new LinkedHashMap<>();
            card.put("id", "file:" + file);
            card.put("level", "file");
            card.put("title", file);
            card.put("status", "draft");
            card.put("source", "auto");
            card.put("purpose", firstDoc(types));
            Map<String, Object> stats = new LinkedHashMap<>();
            stats.put("classes", types.size());
            stats.put("functions", functions.size());
            card.put("stats", stats);
            card.put("last_indexed", graph.generatedAt);
            List<Map<String, Object>> fns = new ArrayList<>();
            for (CodeEntity m : functions) {
                Map<String, Object> fn = new LinkedHashMap<>();
                fn.put("id", m.id);
                fn.put("name", m.name);
                fn.put("signature", signature(m));
                fn.put("summary", truncate(m.doc == null ? "" : m.doc, 160));
                fn.put("line", lineOfLocation(m.location));
                fns.add(fn);
            }
            card.put("functions", fns);
            YAML.writeValue(target.toFile(), card);
            written++;
        }
        return written;
    }

    public static String cardFileName(String file) {
        return file.replace('\\', '/').replace("/", "__").replaceAll("[:*?\"<>|]", "_") + ".yaml";
    }

    private static String firstDoc(List<CodeEntity> types) {
        for (CodeEntity e : types) if (e.doc != null && !e.doc.isBlank()) return e.doc.strip();
        return "";
    }

    public static String signature(CodeEntity m) {
        StringBuilder sb = new StringBuilder(m.name == null ? "?" : m.name).append('(').append(m.arity).append(')');
        if (m.returnType != null && !m.returnType.isBlank()) sb.append(" -> ").append(m.returnType);
        return sb.toString();
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        String t = s.replaceAll("\\s+", " ").strip();
        return t.length() <= max ? t : t.substring(0, max - 1) + "…";
    }

    // ================= AI 语义层标注 =================

    public Path aiAnnotationsPath() {
        return atlasDir.resolve("ai").resolve("annotations.json");
    }

    /** 读取 .atlas/ai/annotations.json（不存在返回 null；解析失败打印告警并返回 null） */
    public com.atlas.spi.model.AiAnnotations readAiAnnotations() {
        Path p = aiAnnotationsPath();
        if (!Files.exists(p)) return null;
        try {
            return JSON.readValue(p.toFile(), com.atlas.spi.model.AiAnnotations.class);
        } catch (Exception e) {
            System.err.println("[atlas] AI 标注读取失败，已忽略: " + e.getMessage());
            return null;
        }
    }

    public void writeAiAnnotations(com.atlas.spi.model.AiAnnotations ann) throws IOException {
        Path dir = atlasDir.resolve("ai");
        Files.createDirectories(dir);
        JSON.writeValue(aiAnnotationsPath().toFile(), ann);
    }

    // ================= 报告 =================

    public void writeReport(String markdown) throws IOException {
        Path dir = atlasDir.resolve("reports");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("overview.md"), markdown, StandardCharsets.UTF_8);
    }

    public GraphModel loadGraph() throws IOException {
        Path p = atlasDir.resolve("model/graph.json");
        if (!Files.exists(p)) {
            throw new IOException("未找到 .atlas/model/graph.json，请先运行: atlas scan");
        }
        return JSON.readValue(p.toFile(), GraphModel.class);
    }

    public List<Flow> loadFlows() throws IOException {
        Path p = atlasDir.resolve("model/flows.json");
        if (!Files.exists(p)) {
            throw new IOException("未找到 .atlas/model/flows.json，请先运行: atlas scan");
        }
        return JSON.readValue(p.toFile(), new TypeReference<List<Flow>>() {
        });
    }

    public static ObjectMapper json() {
        return JSON;
    }

    public static ObjectMapper jsonCompact() {
        return JSONL;
    }
}
