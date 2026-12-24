package com.atlas.ai;

import com.atlas.spi.model.AiAnnotations;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.Evidence;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.FrameworkResult;
import com.atlas.spi.model.LayerRole;

import java.util.HashMap;
import java.util.Map;

/**
 * 把 AI 语义层标注合并进核心事实：只接受契约里的通用字段（layer / role / flowRole / component / resource / entry）。
 * 合并优先级：人工 overrides > AI 标注 > 语言适配器默认 > UNCLASSIFIED。
 */
public class AiAnnotationApplier {

    public static void apply(FactBatch facts, AiAnnotations ann) {
        if (ann == null || facts == null) return;
        Map<String, CodeEntity> byId = new HashMap<>();
        for (CodeEntity e : facts.entities) byId.put(e.id, e);

        // 先包级、后实体级：同一 AI 标注层里，实体级标注更具体，优先级更高
        if (ann.packages != null) {
            for (AiAnnotations.LayerHint h : ann.packages) {
                if (h == null || h.path == null || h.path.isBlank()) continue;
                String prefix = normalize(h.path);
                for (CodeEntity e : facts.entities) {
                    if (matchesPrefix(e, prefix)) applyHint(e, h, "ai:package:" + h.path);
                }
            }
        }
        if (ann.entities != null) {
            for (AiAnnotations.LayerHint h : ann.entities) {
                if (h == null || h.id == null) continue;
                CodeEntity e = byId.get(h.id);
                if (e != null) applyHint(e, h, "ai:entity");
            }
        }
    }

    public static FrameworkResult extras(AiAnnotations ann) {
        FrameworkResult r = new FrameworkResult();
        if (ann == null) return r;
        if (ann.components != null) r.components.addAll(ann.components);
        if (ann.resources != null) r.resources.addAll(ann.resources);
        if (ann.entries != null) r.entryComponentIds.addAll(ann.entries);
        return r;
    }

    public static int hintCount(AiAnnotations ann) {
        if (ann == null) return 0;
        int n = 0;
        if (ann.packages != null) n += ann.packages.size();
        if (ann.entities != null) n += ann.entities.size();
        if (ann.components != null) n += ann.components.size();
        if (ann.resources != null) n += ann.resources.size();
        if (ann.entries != null) n += ann.entries.size();
        return n;
    }

    private static void applyHint(CodeEntity e, AiAnnotations.LayerHint h, String rule) {
        if (h.layer != null && !h.layer.isBlank()) {
            try {
                e.layer = LayerRole.valueOf(h.layer.trim().toUpperCase());
            } catch (Exception ignored) {
                return;
            }
        }
        if (h.role != null && !h.role.isBlank()) e.role = h.role.trim();
        if (h.flowRole != null && !h.flowRole.isBlank()) e.flowRole = h.flowRole.trim();
        if (h.confidence > 0) e.confidence = h.confidence;
        e.evidence.add(new Evidence(fileOf(e), lineOf(e), rule, h.reason == null ? "" : h.reason));
    }

    private static boolean matchesPrefix(CodeEntity e, String prefix) {
        String f = fileOf(e);
        if (f == null) return false;
        f = f.replace('\\', '/');
        return f.equals(prefix) || f.startsWith(prefix + "/");
    }

    private static String normalize(String p) {
        String s = p.trim().replace('\\', '/');
        while (s.startsWith("./")) s = s.substring(2);
        while (s.startsWith("/")) s = s.substring(1);
        while (s.endsWith("/")) s = s.substring(0, s.length() - 1);
        return s;
    }

    private static String fileOf(CodeEntity e) {
        if (e.location == null) return null;
        int i = e.location.lastIndexOf(':');
        return i > 0 ? e.location.substring(0, i) : e.location;
    }

    private static int lineOf(CodeEntity e) {
        if (e.location == null) return 0;
        int i = e.location.lastIndexOf(':');
        if (i > 0) {
            try {
                return Integer.parseInt(e.location.substring(i + 1));
            } catch (Exception ignored) {
            }
        }
        return 0;
    }
}
