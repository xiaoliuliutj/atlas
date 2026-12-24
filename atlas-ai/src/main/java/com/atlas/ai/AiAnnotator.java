package com.atlas.ai;

import com.atlas.spi.config.AtlasConfig;
import com.atlas.spi.model.AiAnnotations;
import com.atlas.spi.model.Component;
import com.atlas.spi.model.GraphModel;
import com.atlas.spi.model.LayerRole;

import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * AI 语义层入口：构建包级摘要 -> 选 provider（openai / file） -> 标注 -> schema 校验。
 * 结果由调用方写入 .atlas/ai/annotations.json，随后 scan 自动合并（人工 override 优先级更高）。
 */
public class AiAnnotator {

    public static class Result {
        public AiAnnotations annotations;
        public List<String> warnings = new ArrayList<>();
    }

    public Result run(Path projectRoot, GraphModel graph, AtlasConfig config, String providerSpec) throws Exception {
        Map<String, Object> summary = AiSummaryBuilder.build(graph);
        AnnotationProvider provider = resolveProvider(providerSpec, config);
        AiAnnotations ann = provider.annotate(projectRoot, summary, config);
        if (ann == null) ann = new AiAnnotations();
        if (ann.provider == null || ann.provider.isBlank()) ann.provider = provider.id();
        if (ann.model == null && config.ai != null) ann.model = config.ai.model;
        if (ann.generatedAt == null || ann.generatedAt.isBlank()) ann.generatedAt = Instant.now().toString();

        Result r = new Result();
        r.annotations = ann;
        r.warnings = validate(ann, graph);
        return r;
    }

    private AnnotationProvider resolveProvider(String spec, AtlasConfig config) {
        String s = spec;
        if (s == null || s.isBlank()) s = config.ai == null ? "" : config.ai.provider;
        if (s == null) s = "";
        s = s.trim();
        if (s.startsWith("file:")) return new FileAnnotationProvider(s.substring("file:".length()));
        if (s.equals("file")) {
            return new FileAnnotationProvider(".atlas/ai/annotations.json");
        }
        if (s.equals("openai") || s.equals("mock-http") || s.isEmpty()) {
            return new OpenAiAnnotationProvider();
        }
        throw new IllegalArgumentException("未知 AI provider: " + s + "（支持 file:<path> 或 openai）");
    }

    /** 轻量 schema 校验：层枚举、组件/入口引用、必填字段；不通过只告警不硬失败 */
    public List<String> validate(AiAnnotations ann, GraphModel graph) {
        List<String> warnings = new ArrayList<>();
        Set<String> entityIds = new HashSet<>();
        if (graph != null && graph.entities != null) for (var e : graph.entities) entityIds.add(e.id);
        Set<String> compIds = new HashSet<>();
        if (graph != null && graph.components != null) for (Component c : graph.components) compIds.add(c.id);

        checkHints("packages", ann.packages, entityIds, warnings, false);
        checkHints("entities", ann.entities, entityIds, warnings, true);
        if (ann.components != null) {
            for (Component c : ann.components) {
                if (c == null || c.id == null || c.id.isBlank() || c.kind == null || c.kind.isBlank()) {
                    warnings.add("component 缺少 id/kind，已忽略");
                    continue;
                }
                if (c.implRefs != null) {
                    for (String ref : c.implRefs) {
                        if (!entityIds.isEmpty() && !entityIds.contains(ref)) {
                            warnings.add("component " + c.id + " 的 implRef 不存在: " + ref);
                        }
                    }
                }
                compIds.add(c.id);
            }
        }
        if (ann.entries != null) {
            for (String id : ann.entries) {
                if (id != null && !compIds.contains(id)) warnings.add("entry 引用不存在的 component: " + id);
            }
        }
        return warnings;
    }

    private void checkHints(String label, List<AiAnnotations.LayerHint> hints, Set<String> entityIds, List<String> warnings, boolean byId) {
        if (hints == null) return;
        for (AiAnnotations.LayerHint h : hints) {
            if (h == null) continue;
            if (h.layer != null && !h.layer.isBlank()) {
                try {
                    LayerRole.valueOf(h.layer.trim().toUpperCase());
                } catch (Exception e) {
                    warnings.add(label + " hint 非法 layer: " + h.layer + " (" + (byId ? h.id : h.path) + ")");
                }
            }
            if (byId && h.id != null && !entityIds.isEmpty() && !entityIds.contains(h.id)) {
                warnings.add("entity hint 引用了不存在的实体: " + h.id);
            }
        }
    }
}
