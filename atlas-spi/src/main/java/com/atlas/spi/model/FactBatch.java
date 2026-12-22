package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class FactBatch {
    public List<CodeEntity> entities = new ArrayList<>();
    public List<RawEdge> edges = new ArrayList<>();
    public List<RawCall> calls = new ArrayList<>();
    public List<FileFact> files = new ArrayList<>();
    public Set<String> services = new LinkedHashSet<>();
    public Map<String, String> constants = new LinkedHashMap<>();
}
