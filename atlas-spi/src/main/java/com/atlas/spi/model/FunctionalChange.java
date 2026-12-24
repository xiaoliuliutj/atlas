package com.atlas.spi.model;

import java.util.ArrayList;
import java.util.List;

/**
 * 功能级变更（人工 / AI 补记）：需求、意图、影响文件、关联提交。
 * 真相源：.atlas/cards/changes.yml（可提交）。
 */
public class FunctionalChange {
    public String id;
    public String title;
    public String intent;
    public List<String> files = new ArrayList<>();
    public List<String> commits = new ArrayList<>();
    public String source = "manual";
    public String createdAt;
}
