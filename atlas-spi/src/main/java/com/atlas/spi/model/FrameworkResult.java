package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class FrameworkResult {
    public List<Component> components = new ArrayList<>();
    public List<Resource> resources = new ArrayList<>();
    public List<String> entryComponentIds = new ArrayList<>();
    public List<RawEdge> extraEdges = new ArrayList<>();
    /** 未解决项队列：解析不了的前缀 / 绑定 / 表名 / topic / 候选入口（进入 AI 摘要与人工处理） */
    public List<Map<String, Object>> unresolved = new ArrayList<>();
    /** 约定覆盖度：外部适配器按约定文件统计的每条约定命中数（写入 model/coverage.json） */
    public Map<String, Object> coverage = new LinkedHashMap<>();
}
