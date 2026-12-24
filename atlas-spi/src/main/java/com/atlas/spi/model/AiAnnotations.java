package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

/**
 * AI 语义层产物（语言无关）：只使用统一契约里的字段——
 * 包级/实体级语义标注（层、角色、流程角色），以及 AI 识别出的额外组件、资源、入口。
 * 存于 .atlas/ai/annotations.json，scan 时由核心层按「人工 override > AI 标注 > 适配器默认」合并。
 */
public class AiAnnotations {
    public int version = 0;
    public String provider;
    public String model;
    public String generatedAt;
    public List<LayerHint> packages = new ArrayList<>();
    public List<LayerHint> entities = new ArrayList<>();
    public List<Component> components = new ArrayList<>();
    public List<Resource> resources = new ArrayList<>();
    public List<String> entries = new ArrayList<>();

    public static class LayerHint {
        /** packages 用：包/目录前缀（相对项目根，如 app/user）；entities 用：实体 id */
        public String path;
        public String id;
        public String layer;
        public String role;
        public String flowRole;
        public double confidence = 0.6;
        public String reason;
    }
}
