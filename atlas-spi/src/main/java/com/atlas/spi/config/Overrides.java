package com.atlas.spi.config;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class Overrides {
    public int version = 0;
    public Map<String, String> layers = new LinkedHashMap<>();
    /** 外部符号/常量映射（如 "example.com/shared/routeprefix.API": "/api/v1"），传给外部语言适配器 */
    public Map<String, String> constants = new LinkedHashMap<>();
    /** 入口/组件 handler 绑定修正：componentId -> entityId */
    public Map<String, String> bindings = new LinkedHashMap<>();
    /** 组件属性修正：componentId -> attributes 合并 */
    public Map<String, Map<String, Object>> components = new LinkedHashMap<>();
    public FlowsOverride flows = new FlowsOverride();
    public List<String> hide = new ArrayList<>();

    public static class FlowsOverride {
        public Map<String, String> rename = new LinkedHashMap<>();
        public List<List<String>> merge = new ArrayList<>();
        public List<String> hide = new ArrayList<>();
    }
}
