package com.atlas.spi.model;

import java.util.LinkedHashMap;
import java.util.Map;

public class AnnotationInfo {
    public String name;
    public Map<String, String> attrs = new LinkedHashMap<>();

    public AnnotationInfo() {
    }

    public AnnotationInfo(String name) {
        this.name = name;
    }

    public String attr(String key) {
        if (attrs == null) return null;
        for (Map.Entry<String, String> e : attrs.entrySet()) {
            if (e.getKey().equalsIgnoreCase(key)) return e.getValue();
        }
        return null;
    }
}
