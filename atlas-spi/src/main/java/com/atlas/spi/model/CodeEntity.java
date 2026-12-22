package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

public class CodeEntity {
    public String id;
    public String kind;
    public String name;
    public String qualifiedName;
    public String parentId;
    public String service;
    public String module;
    public String lang = "java";
    public LayerRole layer = LayerRole.UNCLASSIFIED;
    public String role;
    public String location;
    public List<AnnotationInfo> annotations = new ArrayList<>();
    public List<Evidence> evidence = new ArrayList<>();
    public double confidence;
    public List<String> tags = new ArrayList<>();
    public String doc;
    public String returnType;
    public int arity;

    public AnnotationInfo annotation(String simpleName) {
        if (annotations == null) return null;
        for (AnnotationInfo a : annotations) {
            if (a.name != null && a.name.equals(simpleName)) return a;
        }
        return null;
    }

    public boolean hasAnnotation(String simpleName) {
        return annotation(simpleName) != null;
    }
}
