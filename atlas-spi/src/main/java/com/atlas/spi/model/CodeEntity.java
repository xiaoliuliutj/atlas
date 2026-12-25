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
    public String lang;
    public LayerRole layer = LayerRole.UNCLASSIFIED;
    public String role;
    /** 语言无关的流程角色：callable（可调用体，参与业务流遍历）/ type / value / trivial（可调用但不进流，如 getter） */
    public String flowRole;
    public String location;
    public List<AnnotationInfo> annotations = new ArrayList<>();
    public List<Evidence> evidence = new ArrayList<>();
    public double confidence;
    public List<String> tags = new ArrayList<>();
    public String doc;
    public String returnType;
    public int arity;
    /** 类型实体的父类/接口声明文本（含泛型实参），如 BaseMapperPlus<SysUser, SysUserVo> */
    public List<String> superTypes = new ArrayList<>();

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
