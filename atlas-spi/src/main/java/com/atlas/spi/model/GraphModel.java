package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class GraphModel {
    public String version = "0";
    public String project;
    public String generatedAt;
    public List<LanguageStat> languages = new ArrayList<>();
    public List<String> services = new ArrayList<>();
    public List<CodeEntity> entities = new ArrayList<>();
    public List<RawEdge> edges = new ArrayList<>();
    public List<Component> components = new ArrayList<>();
    public List<Resource> resources = new ArrayList<>();
    public Map<String, Object> stats = new LinkedHashMap<>();
}
