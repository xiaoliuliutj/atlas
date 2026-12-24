package com.atlas.ai;

import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.GraphModel;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 语言无关的「包级摘要」：给 AI 语义层的最小上下文（不喂全量代码）。
 * 每个包给：文件/实体数、层分布、少量实体样本（id / 名称 / kind / 位置 / 文档摘要）。
 */
public class AiSummaryBuilder {

    public static Map<String, Object> build(GraphModel graph) {
        return build(graph, List.of());
    }

    public static Map<String, Object> build(GraphModel graph, List<Map<String, Object>> unresolved) {
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("project", graph.project);
        root.put("languages", graph.languages == null ? List.of() : graph.languages);
        root.put("schema", Map.of(
                "layerEnum", List.of("ENTRY", "APPLICATION", "DOMAIN", "INFRASTRUCTURE", "SUPPORT", "UNCLASSIFIED"),
                "flowRoleEnum", List.of("callable", "type", "value", "trivial"),
                "componentKinds", List.of("http_endpoint", "rpc", "db", "mq", "scheduler", "channel", "cache")));

        Map<String, Map<String, Object>> pkgs = new LinkedHashMap<>();
        if (graph.entities != null) {
            for (CodeEntity e : graph.entities) {
                String pkg = packageOf(e);
                Map<String, Object> p = pkgs.computeIfAbsent(pkg, k -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("path", k);
                    m.put("entityCount", 0);
                    m.put("layers", new LinkedHashMap<String, Integer>());
                    m.put("samples", new ArrayList<Map<String, Object>>());
                    return m;
                });
                p.put("entityCount", ((Integer) p.get("entityCount")) + 1);
                @SuppressWarnings("unchecked")
                Map<String, Integer> layers = (Map<String, Integer>) p.get("layers");
                String lay = e.layer == null ? "UNCLASSIFIED" : e.layer.name();
                layers.merge(lay, 1, Integer::sum);
                @SuppressWarnings("unchecked")
                List<Map<String, Object>> samples = (List<Map<String, Object>>) p.get("samples");
                if (samples.size() < 8 && ("method".equals(e.kind) || "function".equals(e.kind) || "class".equals(e.kind) || "struct".equals(e.kind) || "interface".equals(e.kind))) {
                    Map<String, Object> s = new LinkedHashMap<>();
                    s.put("id", e.id);
                    s.put("name", e.name);
                    s.put("qualifiedName", e.qualifiedName);
                    s.put("kind", e.kind);
                    s.put("layer", lay);
                    s.put("role", e.role);
                    s.put("flowRole", e.flowRole);
                    s.put("location", e.location);
                    if (e.doc != null && !e.doc.isBlank()) s.put("doc", e.doc.length() > 120 ? e.doc.substring(0, 120) : e.doc);
                    samples.add(s);
                }
            }
        }
        List<Map<String, Object>> pkgList = new ArrayList<>(pkgs.values());
        pkgList.sort(Comparator.comparing(a -> String.valueOf(a.get("path"))));
        root.put("packages", pkgList);

        if (graph.components != null) {
            List<Map<String, Object>> comps = new ArrayList<>();
            for (Component c : graph.components) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("id", c.id);
                m.put("kind", c.kind);
                m.put("name", c.name);
                m.put("implRefs", c.implRefs);
                m.put("attributes", c.attributes == null ? Map.of() : c.attributes);
                comps.add(m);
            }
            root.put("existingComponents", comps);
        }
        if (unresolved != null && !unresolved.isEmpty()) {
            root.put("unresolved", unresolved);
        }
        return root;
    }

    private static String packageOf(CodeEntity e) {
        String f = e.location;
        if (f != null) {
            int i = f.lastIndexOf(':');
            if (i > 0) f = f.substring(0, i);
            f = f.replace('\\', '/');
            int slash = f.lastIndexOf('/');
            if (slash > 0) return f.substring(0, slash);
        }
        if (e.module != null && !e.module.isBlank()) return e.module.replace('\\', '/');
        return ".";
    }
}
