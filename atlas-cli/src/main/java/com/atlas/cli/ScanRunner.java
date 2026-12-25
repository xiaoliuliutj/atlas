package com.atlas.cli;

import com.atlas.ai.AiAnnotationApplier;
import com.atlas.core.FlowDeriver;
import com.atlas.core.GitChangeExtractor;
import com.atlas.core.LayerClassifier;
import com.atlas.spi.FrameworkAdapter;
import com.atlas.spi.LanguageAdapter;
import com.atlas.spi.ProjectContext;
import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.config.Overrides;
import com.atlas.spi.model.AiAnnotations;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.CommitInfo;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.FileFact;
import com.atlas.spi.model.Flow;
import com.atlas.spi.model.FrameworkResult;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.LanguageStat;
import com.atlas.spi.model.RawEdge;
import com.atlas.spi.model.Resource;
import com.atlas.store.AtlasStore;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.ServiceLoader;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * 扫描流水线：项目识别 -> 语言解析（适配器）-> 层分类 -> 框架组件抽取 -> 业务流推导 -> 落盘。
 */
public class ScanRunner {

    public static class ScanSummary {
        public String project;
        public long durationMs;
        public int services;
        public int entities;
        public int methods;
        public int flows;
        public int components;
        public int resources;
        public int edges;
        public int files;
        public int commits;
        public int cards;
        public int aiAnnotations;
        public int unresolved;
        public Map<String, Object> coverage;
        public List<LanguageStat> languages = new ArrayList<>();
        public Map<String, Integer> componentsByKind = new LinkedHashMap<>();
        public Map<String, Integer> flowsByDomain = new LinkedHashMap<>();
    }

    private static final Map<String, String> EXT_LANG = new HashMap<>();

    static {
        EXT_LANG.put("java", "java");
        EXT_LANG.put("kt", "kotlin");
        EXT_LANG.put("kts", "kotlin");
        EXT_LANG.put("scala", "scala");
        EXT_LANG.put("ts", "typescript");
        EXT_LANG.put("tsx", "typescript");
        EXT_LANG.put("js", "javascript");
        EXT_LANG.put("jsx", "javascript");
        EXT_LANG.put("mjs", "javascript");
        EXT_LANG.put("cjs", "javascript");
        EXT_LANG.put("vue", "vue");
        EXT_LANG.put("py", "python");
        EXT_LANG.put("go", "go");
        EXT_LANG.put("rs", "rust");
        EXT_LANG.put("cs", "csharp");
        EXT_LANG.put("php", "php");
        EXT_LANG.put("rb", "ruby");
        EXT_LANG.put("swift", "swift");
        EXT_LANG.put("dart", "dart");
        EXT_LANG.put("c", "c");
        EXT_LANG.put("h", "c");
        EXT_LANG.put("cpp", "cpp");
        EXT_LANG.put("cc", "cpp");
        EXT_LANG.put("hpp", "cpp");
    }

    public ScanSummary run(Path projectRoot) throws IOException {
        long t0 = System.currentTimeMillis();
        Path root = projectRoot.toAbsolutePath().normalize();
        AtlasStore store = new AtlasStore(root);
        store.init();
        AtlasConfig config = store.readConfig();
        Overrides overrides = store.readOverrides();

        ProjectContext ctx = new ProjectContext();
        ctx.root = root;
        ctx.atlasDir = root.resolve(".atlas");
        ctx.config = config;
        collectFiles(root, config, ctx.files);

        // 1) 语言适配器（ServiceLoader SPI，带 fallback）
        List<LanguageAdapter> languageAdapters = discoverLanguages();
        List<LanguageAdapter> activeLanguages = new ArrayList<>();
        boolean autoLang = config.languages == null || config.languages.isEmpty() || config.languages.contains("auto");
        for (LanguageAdapter a : languageAdapters) {
            if (!autoLang && !config.languages.contains(a.id())) continue;
            if (a.detect(ctx)) activeLanguages.add(a);
        }
        FactBatch facts = new FactBatch();
        for (LanguageAdapter a : activeLanguages) {
            FactBatch part = a.parse(ctx);
            facts.entities.addAll(part.entities);
            facts.edges.addAll(part.edges);
            facts.calls.addAll(part.calls);
            facts.files.addAll(part.files);
            facts.services.addAll(part.services);
            facts.constants.putAll(part.constants);
        }
        FrameworkResult extFw = runExternalAdapters(root, config, overrides, facts);
        resolveAnnotationConstants(facts);

        // 1.5) 语言适配器自带的分层/流程角色规则（语言专属逻辑在适配层，核心层不感知）
        for (LanguageAdapter a : activeLanguages) a.classify(ctx, facts);

        // 1.6) AI 语义层标注（可选，.atlas/ai/annotations.json）：优先级 人工 override > AI 标注 > 适配器默认
        AiAnnotations aiAnn = store.readAiAnnotations();
        AiAnnotationApplier.apply(facts, aiAnn);

        // language coverage stats
        List<LanguageStat> langs = computeLanguageStats(ctx, facts);

        // 2) 层兜底归一 + 人工覆盖（核心层不内置任何语言规则）
        LayerClassifier classifier = new LayerClassifier();
        classifier.classify(ctx, facts);
        classifier.applyLayerOverrides(facts, overrides);

        // 3) 框架适配器
        FrameworkResult fw = new FrameworkResult();
        boolean autoFw = config.frameworks == null || config.frameworks.isEmpty() || config.frameworks.contains("auto");
        for (FrameworkAdapter f : discoverFrameworks()) {
            if (!autoFw && !config.frameworks.contains(f.id())) continue;
            if (!f.detect(ctx, facts)) continue;
            FrameworkResult r = f.extract(ctx, facts);
            mergeComponents(fw.components, r.components);
            mergeResources(fw.resources, r.resources);
            fw.entryComponentIds.addAll(r.entryComponentIds);
            fw.extraEdges.addAll(r.extraEdges);
            if (r.unresolved != null) fw.unresolved.addAll(r.unresolved);
        }
        // 外部适配器产出的组件 / 资源 / 入口
        mergeComponents(fw.components, extFw.components);
        mergeResources(fw.resources, extFw.resources);
        fw.entryComponentIds.addAll(extFw.entryComponentIds);
        fw.extraEdges.addAll(extFw.extraEdges);
        // AI 语义层额外产出的组件 / 资源 / 入口
        if (aiAnn != null) {
            FrameworkResult aiFw = AiAnnotationApplier.extras(aiAnn);
            mergeComponents(fw.components, aiFw.components);
            mergeResources(fw.resources, aiFw.resources);
            fw.entryComponentIds.addAll(aiFw.entryComponentIds);
            fw.extraEdges.addAll(aiFw.extraEdges);
            // AI 补丁：修正已有组件属性 / 绑定 / 提升为入口
            fw.entryComponentIds.addAll(AiAnnotationApplier.applyComponentPatches(fw.components, aiAnn));
        }
        // 人工 override：组件属性修正 + handler 绑定（优先级最高）
        applyOverridePatches(fw, overrides);
        // dedupe entry ids
        fw.entryComponentIds = new ArrayList<>(new LinkedHashSet<>(fw.entryComponentIds));

        // 4) 业务流推导
        FlowDeriver.DeriveResult dr = new FlowDeriver().derive(ctx, facts, fw);
        List<Flow> flows = applyFlowOverrides(dr.flows, overrides);

        // 5) 合并边并去重
        List<RawEdge> edges = new ArrayList<>();
        edges.addAll(facts.edges);
        edges.addAll(fw.extraEdges);
        edges.addAll(dr.derivedEdges);
        edges = dedupeEdges(edges);

        // 6) 组装模型
        GraphModel graph = new GraphModel();
        graph.project = (config.project != null && config.project.name != null && !config.project.name.isBlank())
                ? config.project.name : (root.getFileName() == null ? "project" : root.getFileName().toString());
        graph.generatedAt = Instant.now().toString();
        graph.languages = langs;
        List<String> services = new ArrayList<>(facts.services);
        Collections.sort(services);
        graph.services = services;
        graph.entities = facts.entities;
        graph.edges = edges;
        graph.components = fw.components;
        graph.resources = fw.resources;

        Map<String, Integer> compKinds = new LinkedHashMap<>();
        for (Component c : fw.components) compKinds.merge(c.kind == null ? "unknown" : c.kind, 1, Integer::sum);
        Map<String, Integer> flowDomains = new LinkedHashMap<>();
        for (Flow f : flows) flowDomains.merge(f.domain == null ? "unknown" : f.domain, 1, Integer::sum);
        graph.stats.put("entities", graph.entities.size());
        graph.stats.put("edges", graph.edges.size());
        graph.stats.put("components", graph.components.size());
        graph.stats.put("resources", graph.resources.size());
        graph.stats.put("flows", flows.size());
        graph.stats.put("componentsByKind", compKinds);
        graph.stats.put("flowsByDomainSize", flowDomains.size());
        graph.stats.put("languages", activeLanguages.stream().map(LanguageAdapter::id).toList());
        List<Map<String, Object>> unresolved = new ArrayList<>(fw.unresolved == null ? List.of() : fw.unresolved);
        if (extFw.unresolved != null) unresolved.addAll(extFw.unresolved);
        graph.stats.put("unresolved", unresolved.size());

        store.writeAll(graph, flows, facts);
        store.writeUnresolved(unresolved);
        store.writeCoverage(extFw.coverage);

        // 7) 实现级变更（Git 历史）+ 文件卡草稿
        List<CommitInfo> commits = new GitChangeExtractor().collect(root);
        store.writeCommits(commits);
        int cardsWritten = store.writeFileCards(graph, false);

        ScanSummary s = new ScanSummary();
        s.project = graph.project;
        s.durationMs = System.currentTimeMillis() - t0;
        s.services = services.size();
        s.entities = facts.entities.size();
        s.methods = (int) facts.entities.stream().filter(e -> "method".equals(e.kind)).count();
        s.flows = flows.size();
        s.components = fw.components.size();
        s.resources = fw.resources.size();
        s.edges = edges.size();
        s.files = ctx.files.size();
        s.commits = commits.size();
        s.cards = cardsWritten;
        s.aiAnnotations = AiAnnotationApplier.hintCount(aiAnn);
        s.unresolved = unresolved.size();
        s.coverage = extFw.coverage;
        s.languages = langs;
        s.componentsByKind = compKinds;
        s.flowsByDomain = flowDomains;
        return s;
    }

    /**
     * 外部语言适配器协议（v0）：让非 JVM 解析器以子进程方式接入。
     * 配置 adapters.external 列出的命令在项目根目录执行，env 带 ATLAS_PROJECT；
     * stdout 每行一个 JSON：{"type":"entity|edge|call|file|service|constant|component|resource|entry","data":{...}}。
     * component / resource / entry 为 v0.1 扩展：外部适配器可直接产出通用组件、资源与入口。
     */
    private FrameworkResult runExternalAdapters(Path root, AtlasConfig config, Overrides overrides, FactBatch facts) {
        FrameworkResult ext = new FrameworkResult();
        if (config.adapters == null || config.adapters.external == null) return ext;
        com.fasterxml.jackson.databind.ObjectMapper om = AtlasStore.jsonCompact();
        String extraRootsJson = null;
        String externalConstantsJson = null;
        try {
            if (config.go != null && config.go.extraRoots != null && !config.go.extraRoots.isEmpty()) {
                extraRootsJson = om.writeValueAsString(config.go.extraRoots);
            }
            if (overrides != null && overrides.constants != null && !overrides.constants.isEmpty()) {
                externalConstantsJson = om.writeValueAsString(overrides.constants);
            }
        } catch (Exception ignored) {
        }
        for (String cmd : config.adapters.external) {
            if (cmd == null || cmd.isBlank()) continue;
            try {
                java.util.List<String> parts = new java.util.ArrayList<>(java.util.Arrays.asList(cmd.trim().split("\\s+")));
                ProcessBuilder pb = new ProcessBuilder(parts);
                pb.directory(root.toFile());
                pb.environment().put("ATLAS_PROJECT", root.toString());
                if (extraRootsJson != null) pb.environment().put("ATLAS_EXTRA_ROOTS", extraRootsJson);
                if (externalConstantsJson != null) pb.environment().put("ATLAS_EXTERNAL_CONSTANTS", externalConstantsJson);
                pb.redirectError(ProcessBuilder.Redirect.INHERIT);
                Process p = pb.start();
                try (java.io.BufferedReader br = new java.io.BufferedReader(
                        new java.io.InputStreamReader(p.getInputStream(), java.nio.charset.StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        line = line.trim();
                        if (line.isEmpty()) continue;
                        com.fasterxml.jackson.databind.JsonNode node = om.readTree(line);
                        String type = node.path("type").asText("");
                        com.fasterxml.jackson.databind.JsonNode data = node.path("data");
                        switch (type) {
                            case "entity" -> {
                                CodeEntity e = om.treeToValue(data, CodeEntity.class);
                                if (e.lang == null) e.lang = "external";
                                facts.entities.add(e);
                            }
                            case "edge" -> facts.edges.add(om.treeToValue(data, RawEdge.class));
                            case "call" -> facts.calls.add(om.treeToValue(data, com.atlas.spi.model.RawCall.class));
                            case "file" -> facts.files.add(om.treeToValue(data, FileFact.class));
                            case "service" -> facts.services.add(data.asText());
                            case "constant" -> {
                                String key = data.path("key").asText(null);
                                if (key != null) facts.constants.put(key, data.path("value").asText(""));
                            }
                            case "component" -> ext.components.add(om.treeToValue(data, Component.class));
                            case "resource" -> ext.resources.add(om.treeToValue(data, Resource.class));
                            case "entry" -> ext.entryComponentIds.add(data.asText());
                            case "unresolved" -> ext.unresolved.add(om.convertValue(data, new com.fasterxml.jackson.core.type.TypeReference<Map<String, Object>>() {}));
                            case "coverage" -> ext.coverage.putAll(om.convertValue(data, new com.fasterxml.jackson.core.type.TypeReference<Map<String, Object>>() {}));
                            default -> {
                            }
                        }
                    }
                }
                p.waitFor();
            } catch (Exception e) {
                System.err.println("[atlas] external adapter failed: " + cmd + " -> " + e.getMessage());
            }
        }
        return ext;
    }

    private void resolveAnnotationConstants(FactBatch facts) {
        if (facts.constants.isEmpty()) return;
        for (CodeEntity e : facts.entities) {
            if (e.annotations == null) continue;
            for (com.atlas.spi.model.AnnotationInfo a : e.annotations) {
                if (a.attrs == null) continue;
                for (Map.Entry<String, String> en : a.attrs.entrySet()) {
                    String v = en.getValue();
                    if (v == null) continue;
                    String t = v.trim();
                    String c = facts.constants.get(t);
                    if (c == null) {
                        int i = t.lastIndexOf('.');
                        while (i > 0 && c == null) {
                            c = facts.constants.get(t.substring(i + 1));
                            i = t.lastIndexOf('.', i - 1);
                        }
                    }
                    if (c != null) en.setValue(c);
                }
            }
        }
    }

    private List<LanguageStat> computeLanguageStats(ProjectContext ctx, FactBatch facts) {
        Set<String> parsed = new HashSet<>();
        for (FileFact f : facts.files) if (f.parsed) parsed.add(f.path);
        Map<String, int[]> map = new LinkedHashMap<>();
        for (Path p : ctx.files) {
            String fn = p.getFileName().toString();
            int dot = fn.lastIndexOf('.');
            if (dot < 0) continue;
            String lang = EXT_LANG.get(fn.substring(dot + 1).toLowerCase());
            if (lang == null) continue;
            int[] arr = map.computeIfAbsent(lang, k -> new int[3]);
            arr[0]++;
            if (parsed.contains(ctx.relative(p))) arr[1]++;
            else arr[2]++;
        }
        List<LanguageStat> out = new ArrayList<>();
        for (Map.Entry<String, int[]> e : map.entrySet()) {
            out.add(new LanguageStat(e.getKey(), e.getValue()[0], e.getValue()[1], e.getValue()[2]));
        }
        out.sort((a, b) -> Integer.compare(b.files, a.files));
        return out;
    }

    private void applyOverridePatches(FrameworkResult fw, Overrides ov) {
        if (ov == null) return;
        Map<String, Component> byId = new HashMap<>();
        for (Component c : fw.components) if (c != null && c.id != null) byId.put(c.id, c);
        if (ov.components != null) {
            for (Map.Entry<String, Map<String, Object>> e : ov.components.entrySet()) {
                Component c = byId.get(e.getKey());
                if (c == null || e.getValue() == null) continue;
                if (c.attributes == null) c.attributes = new LinkedHashMap<>();
                c.attributes.putAll(e.getValue());
            }
        }
        if (ov.bindings != null) {
            for (Map.Entry<String, String> e : ov.bindings.entrySet()) {
                Component c = byId.get(e.getKey());
                if (c == null || e.getValue() == null || e.getValue().isBlank()) continue;
                if (c.attributes == null) c.attributes = new LinkedHashMap<>();
                c.attributes.put("handlerEntityId", e.getValue());
                if (c.implRefs == null) c.implRefs = new ArrayList<>();
                if (!c.implRefs.contains(e.getValue())) c.implRefs.add(e.getValue());
                fw.entryComponentIds.add(c.id);
            }
        }
    }

    private void mergeComponents(List<Component> dst, List<Component> src) {
        Set<String> ids = new HashSet<>();
        for (Component c : dst) ids.add(c.id);
        for (Component c : src) {
            if (ids.add(c.id)) dst.add(c);
        }
    }

    private void mergeResources(List<Resource> dst, List<Resource> src) {
        Map<String, Resource> byId = new LinkedHashMap<>();
        for (Resource r : dst) byId.put(r.id, r);
        for (Resource r : src) {
            Resource ex = byId.get(r.id);
            if (ex == null) {
                byId.put(r.id, r);
                dst.add(r);
            } else {
                for (String op : r.operations) if (!ex.operations.contains(op)) ex.operations.add(op);
                ex.evidence.addAll(r.evidence);
            }
        }
    }

    private List<RawEdge> dedupeEdges(List<RawEdge> edges) {
        Map<String, RawEdge> map = new LinkedHashMap<>();
        for (RawEdge e : edges) {
            if (e == null || e.from == null || e.to == null) continue;
            String key = e.from + "->" + e.to + ":" + e.kind;
            RawEdge prev = map.get(key);
            if (prev == null) map.put(key, e);
            else if (e.confidence > prev.confidence) prev.confidence = e.confidence;
        }
        return new ArrayList<>(map.values());
    }

    private List<Flow> applyFlowOverrides(List<Flow> flows, Overrides ov) {
        List<Flow> out = new ArrayList<>(flows);
        if (ov == null) return out;
        Map<String, Flow> byId = new LinkedHashMap<>();
        for (Flow f : out) byId.put(f.id, f);
        if (ov.flows != null) {
            if (ov.flows.rename != null) {
                for (Map.Entry<String, String> e : ov.flows.rename.entrySet()) {
                    Flow f = byId.get(e.getKey());
                    if (f != null && e.getValue() != null && !e.getValue().isBlank()) {
                        f.name = e.getValue();
                        f.source = "manual";
                    }
                }
            }
            if (ov.flows.merge != null) {
                for (List<String> group : ov.flows.merge) {
                    if (group == null || group.size() < 2) continue;
                    Flow first = byId.get(group.get(0));
                    if (first == null) continue;
                    for (int i = 1; i < group.size(); i++) {
                        Flow other = byId.get(group.get(i));
                        if (other == null) continue;
                        mergeFlow(first, other);
                        out.remove(other);
                        byId.remove(other.id);
                    }
                    first.source = "manual";
                }
            }
            if (ov.flows.hide != null) {
                out.removeIf(f -> ov.flows.hide.contains(f.id));
            }
        }
        if (ov.hide != null && !ov.hide.isEmpty()) {
            out.removeIf(f -> ov.hide.contains(f.id));
        }
        return out;
    }

    private void mergeFlow(Flow a, Flow b) {
        for (String n : b.businessNodes) if (!a.businessNodes.contains(n)) a.businessNodes.add(n);
        for (String n : b.collapsedComponents) if (!a.collapsedComponents.contains(n)) a.collapsedComponents.add(n);
        for (String n : b.entryIds) if (!a.entryIds.contains(n)) a.entryIds.add(n);
        for (String n : b.aliases) if (!a.aliases.contains(n)) a.aliases.add(n);
        for (String n : b.subflows) if (!a.subflows.contains(n)) a.subflows.add(n);
        a.nodeIds = new ArrayList<>(new LinkedHashSet<>() {{
            addAll(a.entryIds);
            addAll(a.businessNodes);
            addAll(a.collapsedComponents);
        }});
    }

    private List<LanguageAdapter> discoverLanguages() {
        List<LanguageAdapter> list = new ArrayList<>();
        for (LanguageAdapter a : ServiceLoader.load(LanguageAdapter.class)) list.add(a);
        if (list.isEmpty()) {
            try {
                Class<?> c = Class.forName("com.atlas.lang.java.JavaLanguageAdapter");
                list.add((LanguageAdapter) c.getDeclaredConstructor().newInstance());
            } catch (Exception ignored) {
            }
        }
        return list;
    }

    private List<FrameworkAdapter> discoverFrameworks() {
        List<FrameworkAdapter> list = new ArrayList<>();
        for (FrameworkAdapter f : ServiceLoader.load(FrameworkAdapter.class)) list.add(f);
        if (list.isEmpty()) {
            try {
                Class<?> c = Class.forName("com.atlas.spring.SpringFrameworkAdapter");
                list.add((FrameworkAdapter) c.getDeclaredConstructor().newInstance());
            } catch (Exception ignored) {
            }
        }
        return list;
    }

    private void collectFiles(Path root, AtlasConfig cfg, List<Path> out) throws IOException {
        List<Pattern> excludes = new ArrayList<>();
        List<String> patterns = cfg.scan != null && cfg.scan.exclude != null ? cfg.scan.exclude : AtlasConfig.defaultExcludes();
        for (String p : patterns) excludes.add(globToPattern(p));
        try (Stream<Path> stream = Files.walk(root)) {
            stream.filter(Files::isRegularFile).forEach(p -> {
                String rel = root.relativize(p).toString().replace('\\', '/');
                for (String seg : rel.split("/")) {
                    if (seg.equals("target") || seg.equals("build") || seg.equals("node_modules") || seg.equals(".git") || seg.equals(".atlas") || seg.equals(".idea") || seg.equals(".vscode")) {
                        return;
                    }
                }
                if (rel.endsWith(".class") || rel.endsWith(".jar") || rel.endsWith(".zip") || rel.endsWith(".png") || rel.endsWith(".jpg") || rel.endsWith(".gif") || rel.endsWith(".svg") || rel.endsWith(".ico") || rel.endsWith(".woff") || rel.endsWith(".woff2") || rel.endsWith(".ttf")) return;
                try {
                    if (Files.size(p) > 4L * 1024 * 1024) return;
                } catch (IOException ignored) {
                }
                for (Pattern pat : excludes) {
                    if (pat.matcher(rel).matches()) return;
                }
                out.add(p);
            });
        }
        Collections.sort(out);
    }

    private Pattern globToPattern(String glob) {
        String g = glob.trim().replace('\\', '/');
        StringBuilder sb = new StringBuilder("^");
        for (int i = 0; i < g.length(); i++) {
            char c = g.charAt(i);
            if (c == '*') {
                if (i + 1 < g.length() && g.charAt(i + 1) == '*') {
                    i++;
                    if (i + 1 < g.length() && g.charAt(i + 1) == '/') {
                        i++;
                        sb.append("(?:.*/)?");
                    } else {
                        sb.append(".*");
                    }
                } else {
                    sb.append("[^/]*");
                }
            } else if (c == '?') {
                sb.append("[^/]");
            } else if ("\\.[]{}()+-^$|".indexOf(c) >= 0) {
                sb.append('\\').append(c);
            } else {
                sb.append(c);
            }
        }
        sb.append('$');
        return Pattern.compile(sb.toString());
    }
}
