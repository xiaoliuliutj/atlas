package com.atlas.spi.model;

/**
 * 虚索引：一跳软引用（change_pair 关联改动 / concept 业务概念 / note 人工备注）。
 * 真相源：.atlas/virtual_refs.yml（可提交）。
 */
public class VirtualRef {
    public String id;
    public String kind = "change_pair";
    public String from;
    public String to;
    public String label;
    public String note;
    public String createdAt;
}
