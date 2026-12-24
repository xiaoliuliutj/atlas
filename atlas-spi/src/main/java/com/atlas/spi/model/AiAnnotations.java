package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * AI 语义层产物（语言无关）：只使用统一契约里的字段——
 * 包级/实体级语义标注（层、角色、流程角色），AI 识别出的额外组件、资源、入口，
 * 以及对已有组件的补丁（patches）与符号级规则（rules，如自定义订阅注册函数）。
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
    /** 对已有组件的补丁：合并 attributes / 追加 implRefs / 修正名称 / 可提升为入口 */
    public List<ComponentPatch> patches = new ArrayList<>();
    /** 符号级规则：如 subscriptionRegistrar（自定义订阅注册函数）等，由语言适配器消费 */
    public List<Rule> rules = new ArrayList<>();
    /**
     * 语义标注：流摘要与业务域 / 业务对象（表模型 → 业务概念）/ 外部系统命名。
     * 每条带证据和证据哈希；stale 表示证据哈希与当前代码不一致。由 atlas annotate --apply 校验后写入。
     */
    public List<Semantic> semantics = new ArrayList<>();

    public static class Semantic {
        /** flow | object | external */
        public String kind;
        /** 流 id / 实体 id / 组件 id */
        public String target;
        public String name;
        public String summary;
        public String domain;
        public String evidenceHash;
        public boolean stale;
        public List<SemanticEvidence> evidence = new ArrayList<>();
    }

    public static class SemanticEvidence {
        /** node（实体或组件）| entity（实体）| file（文件行） */
        public String kind;
        public String id;
        public String file;
        public int line;
    }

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

    public static class ComponentPatch {
        /** 已有组件的 id */
        public String target;
        public String name;
        public Map<String, Object> attributes = new LinkedHashMap<>();
        public List<String> implRefs = new ArrayList<>();
        public Double confidence;
        public Boolean entry;
        public String reason;
    }

    public static class Rule {
        /** 规则类型：subscriptionRegistrar / mqRegistrar / entryRegistrar ... */
        public String kind;
        /** 符号：实体 id / Type.Method / importPath.field / 方法名 */
        public String symbol;
        public Map<String, Object> config = new LinkedHashMap<>();
        public String reason;
        public double confidence = 0.7;
    }
}
