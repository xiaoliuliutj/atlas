package com.atlas.core;

import com.atlas.spi.ProjectContext;
import com.atlas.spi.config.Overrides;
import com.atlas.spi.model.CodeEntity;
import com.atlas.spi.model.FactBatch;
import com.atlas.spi.model.LayerRole;

/**
 * 语言无关的层解析：核心层不内置任何语言/框架规则。
 * 分层来源优先级：人工 override > AI 标注（scan 前已应用）> 语言适配器默认（LanguageAdapter.classify）> UNCLASSIFIED。
 * 这里只做兜底归一与人工覆盖。
 */
public class LayerClassifier {

    public void classify(ProjectContext ctx, FactBatch facts) {
        for (CodeEntity e : facts.entities) {
            if (e.layer == null) e.layer = LayerRole.UNCLASSIFIED;
            if (e.role == null) e.role = "unclassified";
        }
    }

    public void applyLayerOverrides(FactBatch facts, Overrides ov) {
        if (ov == null || ov.layers == null || ov.layers.isEmpty()) return;
        for (CodeEntity e : facts.entities) {
            String v = ov.layers.get(e.id);
            if (v == null || v.isBlank()) continue;
            String[] parts = v.split(":");
            try {
                e.layer = LayerRole.valueOf(parts[0].trim().toUpperCase());
                if (parts.length > 1) e.role = parts[1].trim();
                e.confidence = 1.0;
                e.evidence.add(new com.atlas.spi.model.Evidence(locationFile(e), locationLine(e), "override", "manual override from overrides.yaml"));
            } catch (Exception ignored) {
                // ignore invalid override value
            }
        }
    }

    private String locationFile(CodeEntity e) {
        if (e.location == null) return null;
        int i = e.location.lastIndexOf(':');
        return i > 0 ? e.location.substring(0, i) : e.location;
    }

    private int locationLine(CodeEntity e) {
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
